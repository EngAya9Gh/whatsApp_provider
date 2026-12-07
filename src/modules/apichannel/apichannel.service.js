// API channel: a business builds the chat into its own product (a mobile app, a portal or an ERP with its own
// chat screen) and Wakeel is the team's inbox behind it. Nothing is installed in the product: its server
//   - sends each customer message: POST /api/v1/api-channels/:id/messages (API key), with who the customer is
//     (channels/contact.identity: id, name, email, phone, attributes)
//   - gets the team's replies as the signed webhook message.sent (modules/webhooks), or reads the conversation:
//     GET /api/v1/api-channels/:id/messages?user_id=…
// Conversations are ordinary Live Chat ones (address `api:<user id>`) with tickets, teams, working hours, flows
// and the AI agent; replies are not sent anywhere by Wakeel itself (channel.sender keeps them).
const crypto = require('crypto');
const prisma = require('../../config/prisma');
const ChatThread = require('../../models/mongo/ChatThread');
const ChatMessage = require('../../models/mongo/ChatMessage');
const contactIdentity = require('../channels/contact.identity');

const PROVIDER = 'API';
const MAX_TEXT = 4096;
const MEDIA_TYPES = ['image', 'video', 'audio', 'document'];
const FIELDS = { id: true, tenantId: true, providerType: true, name: true, status: true, settings: true, createdAt: true };

const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });
const addressOf = (userId) => `api:${userId}`;
const enabled = (channel) => channel.settings?.enabled !== false;

const view = (channel) => ({ id: channel.id, name: channel.name || '', enabled: enabled(channel), createdAt: channel.createdAt });

/** One message of the conversation as the business's server reads it (never the team's notes) */
function toApi(m) {
  const outbound = m.direction === 'OUTBOUND';
  return {
    id: String(m._id),
    direction: outbound ? 'outbound' : 'inbound',
    from: outbound ? (m.isAutomated ? 'bot' : 'agent') : 'customer',
    type: String(m.type || 'TEXT').toLowerCase(),
    text: m.interactive?.body ?? m.content ?? '',
    options: outbound && Array.isArray(m.interactive?.options) ? m.interactive.options.map(o => ({ id: o.id, title: o.title })) : null,
    link: outbound && m.interactive?.link ? { text: m.interactive.link.text, url: m.interactive.link.url } : null,
    media_url: m.mediaUrl || null,
    mime_type: m.mediaMime || null,
    status: String(m.status || '').toLowerCase() || null,
    created_at: new Date(m.createdAt || Date.now()).toISOString()
  };
}

class ApiChannelService {
  // ─── Dashboard ──────────────────────────────────────────────────────

  async list(tenantId) {
    const channels = await prisma.whatsAppChannel.findMany({ where: { tenantId, providerType: PROVIDER }, select: FIELDS, orderBy: { createdAt: 'asc' } });
    return channels.map(view);
  }

  async create(tenantId, { name } = {}) {
    const clean = String(name || '').trim().slice(0, 80);
    if (!clean) throw httpError(400, 'Write the channel name, e.g. "Mobile app"');
    const channel = await prisma.whatsAppChannel.create({
      data: { tenantId, providerType: PROVIDER, name: clean, status: 'CONNECTED', settings: { enabled: true } },
      select: FIELDS
    });
    return view(channel);
  }

  async _row(tenantId, id) {
    const channel = await prisma.whatsAppChannel.findFirst({ where: { id: String(id), tenantId, providerType: PROVIDER }, select: FIELDS });
    if (!channel) throw httpError(404, 'API channel not found', 'NOT_FOUND');
    return channel;
  }

  async update(tenantId, id, { name, enabled: on } = {}) {
    const channel = await this._row(tenantId, id);
    const data = {};
    if (name !== undefined) {
      const clean = String(name || '').trim().slice(0, 80);
      if (!clean) throw httpError(400, 'Write the channel name');
      data.name = clean;
    }
    if (on !== undefined) data.settings = { ...(channel.settings || {}), enabled: on !== false };
    if (!Object.keys(data).length) return view(channel);
    return view(await prisma.whatsAppChannel.update({ where: { id: channel.id }, data, select: FIELDS }));
  }

  /** Only a channel without tickets can be deleted (the reports keep them); otherwise switch it off */
  async remove(tenantId, id) {
    const channel = await this._row(tenantId, id);
    const tickets = await prisma.ticket.count({ where: { channelId: channel.id } });
    if (tickets > 0) throw httpError(409, 'This channel has tickets in the reports. Switch it off instead of deleting it.', 'HAS_TICKETS');
    await prisma.whatsAppChannel.delete({ where: { id: channel.id } });
    return { deleted: true };
  }

  // ─── The business's server ──────────────────────────────────────────

  /**
   * A customer's message from the business's product → Live Chat.
   * body: { user: { id, name?, email?, phone?, attributes? }, text?, media?: { url, type, mime_type? },
   *         interactive_id?, message_id? }
   * message_id (the product's own id) makes a retry safe: the same id is taken once.
   */
  async receive(tenantId, channelId, body = {}) {
    const channel = await this._row(tenantId, channelId);
    if (!enabled(channel)) throw httpError(409, 'This API channel is switched off in the dashboard', 'CHANNEL_OFF');

    const { identity, errors } = contactIdentity.normalizeIdentity(body.user, { strict: true });
    if (!identity) throw httpError(400, errors.join(' · '), 'BAD_USER');

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (text.length > MAX_TEXT) throw httpError(400, `text must be at most ${MAX_TEXT} characters`);
    let media = null;
    if (body.media != null) {
      const m = body.media;
      const url = typeof m?.url === 'string' ? m.url.trim() : '';
      if (!/^https:\/\/\S+$/i.test(url) || url.length > 2000) throw httpError(400, 'media.url must be an https:// link to the file');
      if (!MEDIA_TYPES.includes(m.type)) throw httpError(400, `media.type must be one of: ${MEDIA_TYPES.join(', ')}`);
      media = { url, type: m.type, mime: typeof m.mime_type === 'string' ? m.mime_type.slice(0, 100) : null };
    }
    if (!text && !media) throw httpError(400, 'Send text, media, or both');
    const interactiveId = typeof body.interactive_id === 'string' && body.interactive_id.trim() ? body.interactive_id.trim().slice(0, 200) : null;

    let externalId;
    if (body.message_id != null) {
      const own = String(body.message_id).trim();
      if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(own)) throw httpError(400, 'message_id: 1 to 100 letters, digits, _ . : or -');
      externalId = `apiin.${channel.id}.${own}`;
    } else {
      externalId = `apiin.${crypto.randomBytes(10).toString('hex')}`;
    }

    const chatService = require('../chat/chat.service');
    const result = await chatService.receiveMessage(tenantId, channel.id, {
      address: addressOf(identity.userId),
      name: identity.name || identity.email || `مستخدم ${identity.userId}`,
      phone: null, // what the product says is shown to the team, not used as a verified number
      info: contactIdentity.identityInfo(identity)
    }, {
      id: externalId,
      type: interactiveId ? 'INTERACTIVE' : media ? media.type.toUpperCase() : 'TEXT',
      content: text,
      hasMedia: !!media,
      mediaUrl: media?.url || null,
      mediaMime: media?.mime || null,
      interactiveId
    });
    // Keyword auto-replies («الرد الآلي») answer when no flow did, as on the other channels
    if (result?.threadId && !result.flowHandled && !result.duplicate && text) {
      await require('../chatbot/autoReply').replyIfMatched(tenantId, { id: channel.id, providerType: PROVIDER }, result.threadId, text);
    }
    return { thread_id: result?.threadId || null, external_id: externalId, duplicate: !!result?.duplicate, flow_handled: !!result?.flowHandled };
  }

  /** The conversation of one customer, oldest first: everything after `after` (ISO time), up to `limit` */
  async messages(tenantId, channelId, { user_id: userId, after, limit } = {}) {
    const channel = await this._row(tenantId, channelId);
    const id = String(userId ?? '').trim();
    if (!id) throw httpError(400, 'user_id is required: the customer\'s id in your system');
    const thread = await ChatThread.findOne({ tenantId, channelId: channel.id, contactPhone: addressOf(id) }).lean();
    if (!thread) return { thread_id: null, messages: [] };

    const query = { threadId: thread._id, isInternal: { $ne: true }, type: { $ne: 'INTERNAL_NOTE' } };
    if (after) {
      const since = new Date(after);
      if (Number.isNaN(since.getTime())) throw httpError(400, 'after must be a date-time, e.g. 2026-12-07T09:30:00Z');
      query.createdAt = { $gt: since };
    }
    const n = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    // The newest `n` when no `after` is given; the next `n` after it otherwise
    const rows = after
      ? await ChatMessage.find(query).sort({ createdAt: 1 }).limit(n).lean()
      : (await ChatMessage.find(query).sort({ createdAt: -1 }).limit(n).lean()).reverse();
    return { thread_id: String(thread._id), messages: rows.map(toApi) };
  }
}

module.exports = new ApiChannelService();
module.exports.PROVIDER = PROVIDER;
module.exports.toApi = toApi;
