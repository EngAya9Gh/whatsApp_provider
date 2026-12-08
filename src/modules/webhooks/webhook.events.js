// Wakeel's public webhook events: what happened, in one envelope for every channel, sent signed and retried
// to the endpoints the tenant registered (webhook.delivery.js). Documented in /api/docs (src/docs/openapi.js).
//
//   { id: "evt_…", type, created_at, account_id, data }
//
//   message.received         a customer wrote, on any channel: WhatsApp (Meta and QR), Instagram, Messenger,
//                            TikTok, the website widget, an API channel
//   message.sent             a message went to the customer from a Live Chat conversation: a person's reply, a flow
//                            step, an automatic reply (any channel); an API channel's replies reach its product this way
//   message.status           Meta reported sent / delivered / read / failed for a message a Meta Cloud number
//                            sent (Live Chat, the API, campaigns, automatic replies)
//   conversation.opened      a ticket was opened on the conversation (the customer wrote, a person, a flow, the API)
//   conversation.assigned    a person (or, from a flow's hand-off, a team) has the conversation now —
//                            "a human took over"; from routing, by hand, a flow, a "take" or the API
//   conversation.unassigned  the person was removed from it
//   conversation.closed      its ticket was closed (by a person, automatically, or the API)
//   conversation.reopened    its ticket was reopened (the customer wrote again, a person, or the API)
//   conversation.rated       the customer answered the rating request of a closed ticket (1 to 5)
//   conversation.summarized  the AI summary of a closed ticket is ready (only when the account uses AI)
//   payment.paid             the gateway confirmed a payment link was paid in full (payments/payment.service)
//   payment.expired          a payment link ran out unpaid
//   payment.canceled         the team withdrew an unpaid payment link
//
// publish() never throws and costs one indexed MongoDB read when the tenant has no endpoint for the event;
// the data of the event (a function) is only built when someone receives it.
const crypto = require('crypto');
const mongoose = require('mongoose');
const logger = require('../../utils/logger');
const { phoneOf } = require('../channels/channel.kinds');

const PAYMENT_EVENTS = { paid: 'payment.paid', expired: 'payment.expired', canceled: 'payment.canceled' };
const EVENT_TYPES = [
  'message.received', 'message.sent', 'message.status',
  'conversation.opened', 'conversation.assigned', 'conversation.unassigned', 'conversation.closed', 'conversation.reopened',
  'conversation.rated', 'conversation.summarized',
  ...Object.values(PAYMENT_EVENTS)
];
// Delivery statuses Meta reports for a sent message, in the order they happen (failed can follow any)
const MESSAGE_STATUSES = ['sent', 'delivered', 'read', 'failed'];
const TEST_EVENT = 'webhook.test';
const CHANNEL_TYPES = { META_CLOUD: 'whatsapp', BAILEYS: 'whatsapp_qr', WEBCHAT: 'webchat', MESSENGER: 'messenger', INSTAGRAM: 'instagram', TIKTOK: 'tiktok', API: 'api' };
const CHANNEL_FIELDS = { id: true, name: true, providerType: true, phoneNumber: true, displayPhoneNumber: true };
// tickets.assigned_via → how the conversation was taken, as the event says it
const VIA = { ROUTING: 'routing', MANUAL: 'manual', SELF: 'self', FLOW: 'flow', OPEN: 'open', REPLY: 'reply', API: 'api' };

const newEventId = () => `evt_${crypto.randomBytes(12).toString('hex')}`;
const buildEvent = (tenantId, type, data) => ({ id: newEventId(), type, created_at: new Date().toISOString(), account_id: tenantId, data });

/** Who did it, for closed / reopened: api (an API key), agent (a person in the dashboard) or system */
const actorSource = (actor) => (actor?.api ? 'api' : actor ? 'agent' : 'system');

function channelInfo(channel, fallbackId = null) {
  if (!channel) return { id: fallbackId, type: null, name: null };
  return {
    id: channel.id,
    type: CHANNEL_TYPES[channel.providerType] || 'whatsapp',
    name: channel.name || channel.displayPhoneNumber || channel.phoneNumber || null
  };
}

const contactInfo = (thread, channel) => ({
  address: thread?.contactPhone || null,
  phone: thread ? phoneOf(thread, channel) : null,
  name: thread?.contactName || null,
  // The customer's id in the business's own system (API channel, signed-in website users), null otherwise
  user_id: thread?.contactInfo?.userId || null
});

/** Media of the inbox is served by the API (/api/v1/chat/media/…): a full URL, fetched with the API key */
function absoluteUrl(u) {
  if (!u) return null;
  if (/^https?:\/\//i.test(u)) return u;
  const base = String(process.env.APP_URL || '').replace(/\/+$/, '');
  return `${base}${u.startsWith('/') ? '' : '/'}${u}`;
}

const locationInfo = (l) => (l && Number.isFinite(Number(l.latitude)) ? {
  latitude: Number(l.latitude), longitude: Number(l.longitude), name: l.name || null, address: l.address || null
} : null);

async function memberOf(tenantId, subUserId) {
  if (!subUserId) return null;
  const prisma = require('../../config/prisma');
  const m = await prisma.subUser.findFirst({ where: { id: subUserId, tenantId }, select: { id: true, name: true } }).catch(() => null);
  return { id: subUserId, name: m?.name || null };
}

async function teamOf(tenantId, channelId) {
  const Team = require('../../models/mongo/Team');
  const team = await Team.findOne({ tenantId, channelIds: channelId }).select('name').lean().catch(() => null);
  return team ? { id: String(team._id), name: team.name || null } : null;
}

/** Ids of the tenant's enabled endpoints that take this event */
async function endpointsFor(tenantId, type) {
  if (mongoose.connection.readyState !== 1) return [];
  const WebhookEndpoint = require('../../models/mongo/WebhookEndpoint');
  const rows = await WebhookEndpoint.find({ tenantId, enabled: true, events: { $in: [type, '*'] } }).select('_id').lean();
  return rows.map(r => r._id);
}

/**
 * Sends an event to the tenant's endpoints that take it. `data` is the event's data, or a function that
 * builds it (called only when an endpoint wants it; returning null cancels the event).
 * Returns the event, or null when nobody receives it. Never throws.
 */
async function publish(tenantId, type, data) {
  try {
    if (!tenantId) return null;
    const endpointIds = await endpointsFor(tenantId, type);
    if (!endpointIds.length) return null;
    const payload = typeof data === 'function' ? await data() : data;
    if (!payload) return null;
    const event = buildEvent(tenantId, type, payload);
    await require('./webhook.delivery').enqueue(tenantId, endpointIds, event);
    return event;
  } catch (err) {
    logger.warn(`[Webhooks] Could not publish ${type} for tenant ${tenantId}: ${err.message}`);
    return null;
  }
}

// ─── message.received ──────────────────────────────────────────────────────────────────────────────

/**
 * A customer message saved in a Live Chat conversation (chat.service _receive), any channel.
 * chatMessage: the saved ChatMessage; message: the channel's message in the common shape (interactiveId).
 */
function messageReceived(tenantId, { channelId, thread, chatMessage, message = {}, ticketId = null, flowHandled = false }) {
  return publish(tenantId, 'message.received', async () => {
    const prisma = require('../../config/prisma');
    const [channel, ticket] = await Promise.all([
      prisma.whatsAppChannel.findUnique({ where: { id: channelId }, select: CHANNEL_FIELDS }).catch(() => null),
      ticketId ? prisma.ticket.findFirst({ where: { id: ticketId, tenantId }, select: { id: true, assignedToId: true } }).catch(() => null) : null
    ]);
    return {
      thread_id: String(thread._id),
      ticket_id: ticket?.id || ticketId || null,
      channel: channelInfo(channel, channelId),
      contact: contactInfo(thread, channel),
      message: {
        id: String(chatMessage._id),
        external_id: chatMessage.metaMessageId || null,
        type: String(chatMessage.type || 'TEXT').toLowerCase(),
        text: chatMessage.content || null,
        media_url: absoluteUrl(chatMessage.mediaUrl),
        mime_type: chatMessage.mediaMime || null,
        interactive_id: message.interactiveId || null,
        location: locationInfo(chatMessage.location),
        timestamp: new Date(chatMessage.createdAt || Date.now()).toISOString()
      },
      assignee: ticket?.assignedToId ? await memberOf(tenantId, ticket.assignedToId) : null,
      flow_handled: !!flowHandled
    };
  });
}

// ─── message.sent ──────────────────────────────────────────────────────────────────────────────────

/**
 * A message to the customer saved in a Live Chat conversation (chat.service): a person's reply, a flow step,
 * an automatic reply… on any channel. A team note or a message that failed is not one. channel: the channel
 * row; chatMessage: the saved ChatMessage.
 */
function messageSent(tenantId, { channel, thread, chatMessage }) {
  if (!chatMessage || chatMessage.isInternal || chatMessage.type === 'INTERNAL_NOTE' || chatMessage.status === 'FAILED') return Promise.resolve(null);
  return publish(tenantId, 'message.sent', async () => {
    const interactive = chatMessage.interactive || null;
    return {
      thread_id: String(thread._id),
      ticket_id: chatMessage.ticketId || null,
      channel: channelInfo(channel, thread.channelId),
      contact: contactInfo(thread, channel),
      message: {
        id: String(chatMessage._id),
        external_id: chatMessage.metaMessageId || null,
        type: String(chatMessage.type || 'TEXT').toLowerCase(),
        text: interactive?.body ?? chatMessage.content ?? null,
        options: Array.isArray(interactive?.options) ? interactive.options.map(o => ({ id: o.id, title: o.title })) : null,
        link: interactive?.link ? { text: interactive.link.text || null, url: interactive.link.url || null } : null,
        media_url: absoluteUrl(chatMessage.mediaUrl),
        mime_type: chatMessage.mediaMime || null,
        location: locationInfo(chatMessage.location),
        // api: sent with an API key (a partner's bot, the business's own system); bot: Wakeel's automation
        sent_by: chatMessage.source === 'API' ? 'api' : chatMessage.isAutomated ? 'bot' : 'agent',
        agent: chatMessage.source !== 'API' && !chatMessage.isAutomated && chatMessage.senderId ? await memberOf(tenantId, chatMessage.senderId) : null,
        timestamp: new Date(chatMessage.createdAt || Date.now()).toISOString()
      }
    };
  });
}

/** The message of a WhatsApp QR (Baileys) event in the common shape, or null for what is not a message */
function describeBaileysMessage(raw) {
  let m = raw || {};
  // Disappearing / view-once / edited wrappers carry the real message inside
  for (let i = 0; i < 3; i++) {
    const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m.documentWithCaptionMessage?.message;
    if (!inner) break;
    m = inner;
  }
  const media = (type, part) => ({ type, text: part.caption || null, mime_type: part.mimetype || null });
  if (m.conversation) return { type: 'text', text: m.conversation };
  if (m.extendedTextMessage) return { type: 'text', text: m.extendedTextMessage.text || '' };
  if (m.imageMessage) return media('image', m.imageMessage);
  if (m.videoMessage) return media('video', m.videoMessage);
  if (m.audioMessage) return media('audio', m.audioMessage);
  if (m.documentMessage) return { ...media('document', m.documentMessage), file_name: m.documentMessage.fileName || null };
  if (m.stickerMessage) return { type: 'sticker', text: null, mime_type: m.stickerMessage.mimetype || null };
  if (m.locationMessage || m.liveLocationMessage) {
    const l = m.locationMessage || m.liveLocationMessage;
    const location = { latitude: Number(l.degreesLatitude), longitude: Number(l.degreesLongitude), name: l.name || null, address: l.address || null };
    return { type: 'location', text: [location.name, location.address].filter(Boolean).join('\n') || null, location };
  }
  if (m.buttonsResponseMessage) return { type: 'interactive', text: m.buttonsResponseMessage.selectedDisplayText || null, interactive_id: m.buttonsResponseMessage.selectedButtonId || null };
  if (m.listResponseMessage) return { type: 'interactive', text: m.listResponseMessage.title || null, interactive_id: m.listResponseMessage.singleSelectReply?.selectedRowId || null };
  if (m.templateButtonReplyMessage) return { type: 'interactive', text: m.templateButtonReplyMessage.selectedDisplayText || null, interactive_id: m.templateButtonReplyMessage.selectedId || null };
  if (m.interactiveResponseMessage) return { type: 'interactive', text: m.interactiveResponseMessage.body?.text || null, interactive_id: null };
  if (m.contactMessage || m.contactsArrayMessage) return { type: 'contacts', text: m.contactMessage?.displayName || null };
  // Reactions, deletions, key distribution, polls updates… are not customer messages
  if (m.reactionMessage || m.protocolMessage || m.senderKeyDistributionMessage || m.pollUpdateMessage) return null;
  return { type: 'unsupported', text: null };
}

const tsOf = (ts) => {
  const n = ts && typeof ts === 'object' && typeof ts.toNumber === 'function' ? ts.toNumber() : Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
};

/**
 * A customer message to a WhatsApp QR number (whatsapp/session.manager.js): channelId is the number it came to.
 * QR numbers have no Live Chat: no conversation id, the reply goes through POST /api/v1/message/send (with the
 * same channel id). Groups, status updates and channels are left out, and a message seen twice is sent once.
 */
async function qrMessageReceived(tenantId, msg, channelId = null) {
  const jid = msg?.key?.remoteJid || '';
  if (!msg?.message || msg.key.fromMe || /@(g\.us|broadcast|newsletter)$/.test(jid)) return null;
  const described = describeBaileysMessage(msg.message);
  if (!described) return null;
  const phone = (msg.key.remoteJidAlt || jid).replace(/@.*$/, '').replace(/:\d+$/, '');
  if (!phone) return null;

  // Reconnections can hand the same message again
  try {
    const { redisClient } = require('../../config/redis');
    if (msg.key.id && redisClient.status === 'ready') {
      const fresh = await redisClient.set(`webhooks:qr-seen:${tenantId}:${channelId || ''}:${msg.key.id}`, '1', 'EX', 24 * 3600, 'NX');
      if (!fresh) return null;
    }
  } catch { /* better twice than never */ }

  return publish(tenantId, 'message.received', async () => {
    const prisma = require('../../config/prisma');
    const channel = await prisma.whatsAppChannel.findFirst({
      where: { tenantId, providerType: 'BAILEYS', ...(channelId && { id: String(channelId) }) },
      select: CHANNEL_FIELDS,
      orderBy: { createdAt: 'asc' }
    }).catch(() => null);
    const { type, text = null, mime_type = null, interactive_id = null, location = null, file_name } = described;
    return {
      thread_id: null,
      ticket_id: null,
      channel: channel ? channelInfo(channel) : { id: null, type: 'whatsapp_qr', name: null },
      contact: { address: phone, phone, name: msg.pushName || null, user_id: null },
      message: {
        id: msg.key.id || null,
        external_id: msg.key.id || null,
        type,
        text,
        media_url: null,
        mime_type,
        interactive_id,
        location,
        ...(file_name !== undefined && { file_name }),
        timestamp: tsOf(msg.messageTimestamp)
      },
      assignee: null,
      flow_handled: false
    };
  });
}

// ─── message.status ────────────────────────────────────────────────────────────────────────────────

/**
 * Meta reported a delivery status for a message one of the account's Meta Cloud numbers sent
 * (workers/meta.webhook.worker.js): statusUpdate is Meta's own status object. Every status Meta reports is
 * passed on, so one can repeat or come late (a "delivered" after "read"): receivers keep the furthest one.
 * The message is found in Live Chat when it is there (thread_id, id); a message sent outside it (an API
 * send, a campaign) still has its external_id, the metaMessageId the API answered with.
 */
function messageStatus(tenantId, { channelId, statusUpdate = {} }) {
  const { id: externalId, status, recipient_id: recipient, timestamp, errors } = statusUpdate;
  if (!externalId || !MESSAGE_STATUSES.includes(status)) return Promise.resolve(null);
  return publish(tenantId, 'message.status', async () => {
    const prisma = require('../../config/prisma');
    const ChatMessage = require('../../models/mongo/ChatMessage');
    const ChatThread = require('../../models/mongo/ChatThread');
    const [channel, chatMessage] = await Promise.all([
      prisma.whatsAppChannel.findUnique({ where: { id: channelId }, select: CHANNEL_FIELDS }).catch(() => null),
      ChatMessage.findOne({ metaMessageId: externalId }).select('threadId ticketId').lean().catch(() => null)
    ]);
    const thread = chatMessage?.threadId
      ? await ChatThread.findById(chatMessage.threadId).select('contactPhone contactName').lean().catch(() => null)
      : null;
    const error = Array.isArray(errors) && errors[0] ? {
      code: errors[0].code ?? null,
      title: errors[0].title || null,
      message: errors[0].message || errors[0].error_data?.details || null
    } : null;
    return {
      thread_id: chatMessage?.threadId ? String(chatMessage.threadId) : null,
      ticket_id: chatMessage?.ticketId || null,
      channel: channelInfo(channel, channelId),
      contact: thread ? contactInfo(thread, channel) : { address: recipient || null, phone: recipient || null, name: null, user_id: null },
      message: {
        id: chatMessage ? String(chatMessage._id) : null,
        external_id: externalId,
        status,
        error,
        timestamp: tsOf(timestamp)
      }
    };
  });
}

// ─── conversation.* ────────────────────────────────────────────────────────────────────────────────

/** What every conversation event carries about the ticket, its conversation and who has it */
async function conversationData(tenantId, ticket, extra = {}) {
  const prisma = require('../../config/prisma');
  const ChatThread = require('../../models/mongo/ChatThread');
  const [thread, channel, assignee, team] = await Promise.all([
    ChatThread.findById(ticket.threadId).select('contactPhone contactName contactInfo').lean().catch(() => null),
    prisma.whatsAppChannel.findUnique({ where: { id: ticket.channelId }, select: CHANNEL_FIELDS }).catch(() => null),
    memberOf(tenantId, ticket.assignedToId),
    teamOf(tenantId, ticket.channelId)
  ]);
  return {
    thread_id: String(ticket.threadId),
    ticket: { id: ticket.id, number: ticket.ticketNumber || null, status: String(ticket.status || '').toLowerCase() || null, subject: ticket.subject || null },
    channel: channelInfo(channel, ticket.channelId),
    contact: contactInfo(thread, channel),
    assignee,
    team,
    ...extra
  };
}

/**
 * Someone has the conversation now. via: routing, manual, self, flow, api, open, reply (or a tickets
 * assigned_via code). A flow's hand-off to a team nobody could be routed to yet: the ticket has no
 * assignee, the event names the team.
 */
function conversationAssigned(tenantId, ticket, { via = 'manual' } = {}) {
  return publish(tenantId, 'conversation.assigned', async () => {
    const data = await conversationData(tenantId, ticket, { via: VIA[via] || String(via).toLowerCase() });
    return data.assignee || data.team ? data : null;
  });
}

function conversationUnassigned(tenantId, ticket, { previousAssigneeId = null, via = 'manual' } = {}) {
  return publish(tenantId, 'conversation.unassigned', async () => conversationData(tenantId, { ...ticket, assignedToId: null }, {
    previous_assignee: await memberOf(tenantId, previousAssigneeId),
    via: VIA[via] || String(via).toLowerCase()
  }));
}

/** by: agent, api, auto (no answer from the customer for the set time) or system */
function conversationClosed(tenantId, ticket, { by = 'agent', resolution = null } = {}) {
  return publish(tenantId, 'conversation.closed', () => conversationData(tenantId, ticket, { closed_by: by, resolution: resolution || null }));
}

/** by: customer (wrote again), agent, api or system */
function conversationReopened(tenantId, ticket, { by = 'agent' } = {}) {
  return publish(tenantId, 'conversation.reopened', () => conversationData(tenantId, ticket, { reopened_by: by }));
}

/** A new ticket on the conversation. by: customer (their message opened it), agent, api or flow */
function conversationOpened(tenantId, ticket, { by = 'customer' } = {}) {
  return publish(tenantId, 'conversation.opened', () => conversationData(tenantId, ticket, { opened_by: by }));
}

/** The customer rated the closed ticket (1 to 5), answering Wakeel's rating request */
function conversationRated(tenantId, ticket, { rating } = {}) {
  const value = Number(rating);
  if (!Number.isInteger(value) || value < 1 || value > 5) return Promise.resolve(null);
  return publish(tenantId, 'conversation.rated', () => conversationData(tenantId, ticket, { rating: value }));
}

/** The AI summary of a closed ticket, written a few seconds after the close (tickets.service _afterClose) */
function conversationSummarized(tenantId, ticket, { summary } = {}) {
  const text = String(summary || '').trim();
  if (!text) return Promise.resolve(null);
  return publish(tenantId, 'conversation.summarized', () => conversationData(tenantId, ticket, { summary: text }));
}

// ─── payment.* ─────────────────────────────────────────────────────────────────────────────────────

/**
 * A payment link sent from Live Chat changed status (payment.service _announce: once per change, and only
 * after the gateway itself confirmed it). link: the PaymentLink after the change. Other statuses send nothing.
 */
function paymentChanged(tenantId, link) {
  const type = PAYMENT_EVENTS[link?.status];
  if (!type) return Promise.resolve(null);
  return publish(tenantId, type, async () => {
    const prisma = require('../../config/prisma');
    const ChatThread = require('../../models/mongo/ChatThread');
    const { toMinor } = require('../payments/payment.gateways');
    const thread = await ChatThread.findById(link.threadId).select('channelId contactPhone contactName').lean().catch(() => null);
    const channel = thread?.channelId
      ? await prisma.whatsAppChannel.findUnique({ where: { id: thread.channelId }, select: CHANNEL_FIELDS }).catch(() => null)
      : null;
    const iso = (d) => (d ? new Date(d).toISOString() : null);
    return {
      payment: {
        id: String(link._id),
        reference: link.reference || null,
        status: link.status,
        amount: link.amount,
        amount_minor: toMinor(link.amount, link.currency),
        currency: link.currency,
        description: link.description,
        provider: link.provider,
        provider_invoice_id: link.providerId || null,
        live: !!link.live,
        url: link.url || null,
        created_at: iso(link.createdAt),
        expires_at: iso(link.expiresAt),
        paid_at: iso(link.paidAt),
        sent_by: link.createdByName || null
      },
      thread_id: link.threadId ? String(link.threadId) : null,
      channel: channelInfo(channel, thread?.channelId || null),
      contact: contactInfo(thread, channel)
    };
  });
}

module.exports = {
  EVENT_TYPES,
  PAYMENT_EVENTS,
  TEST_EVENT,
  CHANNEL_TYPES,
  buildEvent,
  newEventId,
  actorSource,
  publish,
  messageReceived,
  messageSent,
  qrMessageReceived,
  describeBaileysMessage,
  messageStatus,
  MESSAGE_STATUSES,
  conversationOpened,
  conversationAssigned,
  conversationUnassigned,
  conversationClosed,
  conversationReopened,
  conversationRated,
  conversationSummarized,
  paymentChanged
};
