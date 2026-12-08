// The home page (dashboard/src/views/Dashboard.vue): how the business is doing over the last 7 / 30 / 90 days, or
// the days a person picks, across every channel, in a few numbers that each lead to the page with the details
// (Live Chat, the Meta / QR / ticket analytics, Payments, Billing, the connection pages). Only counts of what
// happened: nothing is estimated, and what another page already details (message categories, delivery rates)
// stays there.
//
// What a person sees follows their permissions: the conversations need can_view_analytics and stay on the
// numbers they may use (channels/channel.access), payments need can_manage_settings (as the Payments page),
// the wallet can_view_billing. Everyone sees the state of their channels.
const prisma = require('../../config/prisma');
const ChatThread = require('../../models/mongo/ChatThread');
const ChatMessage = require('../../models/mongo/ChatMessage');
const PaymentGateway = require('../../models/mongo/PaymentGateway');
const PaymentLink = require('../../models/mongo/PaymentLink');
const entitlementService = require('../../services/entitlement.service');
const shiftService = require('../workforce/shift.service');
const { LIVE_CHAT_PROVIDERS } = require('../channels/channel.kinds');
const { CHANNEL_TYPES } = require('../webhooks/webhook.events');
const { responseTimes, keysOf, perDayOf } = require('../analytics/analytics.service');
const { dayRange } = require('../../utils/zonedDay');

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIODS = [7, 30, 90];
const DEFAULT_DAYS = 7;
// Safety cap on rows pulled into memory for one page view
const MAX_ROWS = 200000;
const QR_FEATURES = ['BAILEYS_SEND_MESSAGE', 'BAILEYS_CAMPAIGN', 'BAILEYS_AUTORESPONDER'];
const META_FEATURES = ['META_API', 'META_CAMPAIGN', 'META_AUTORESPONDER', 'META_SEND_MESSAGE', 'META_TEMPLATES'];
// Money spent from the wallet (wallet.service ledger): charges, less what was handed back for them
const SPEND_TYPES = ['CAMPAIGN_CHARGE', 'CHANNEL_FEE', 'REFUND'];
const OPEN_LINK = ['pending', 'failed']; // payment links the customer can still pay
// Where each kind of channel is connected (again)
const CONNECT_PAGES = {
  whatsapp: '/connect-meta',
  whatsapp_qr: '/connect',
  webchat: '/webchat',
  messenger: '/connect-social',
  instagram: '/connect-social',
  tiktok: '/connect-social'
};

const round = (n, digits = 1) => (n === null || n === undefined || Number.isNaN(n) ? null : Math.round(n * 10 ** digits) / 10 ** digits);
const avg = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const between = (date, from, to) => !!date && date >= from && date < to;
/** % change vs the previous period (null when there is nothing to compare with) */
const change = (current, previous) => (previous && current !== null && current !== undefined ? round(((current - previous) / previous) * 100) : null);
const minutes = (ms) => (ms === null ? null : round(ms / 60000, 2));

function periodOf(days) {
  const n = PERIODS.includes(Number(days)) ? Number(days) : DEFAULT_DAYS;
  const end = new Date();
  const start = new Date(end.getTime() - n * DAY_MS);
  return { days: n, start, end, prevStart: new Date(start.getTime() - n * DAY_MS) };
}

/** Every channel the person may use, with whether it works now (QR numbers only with a QR feature) */
function channelList(rows, tenant, { hasQr, allChannels }) {
  const qrRows = hasQr ? rows.filter(r => r.providerType === 'BAILEYS' && r.status !== 'REMOVED') : [];
  const list = [
    ...qrRows.map(r => ({
      id: r.id,
      type: 'whatsapp_qr',
      name: r.name || (r.phoneNumber ? `+${r.phoneNumber}` : null),
      connected: r.status === 'CONNECTED',
      path: CONNECT_PAGES.whatsapp_qr
    })),
    ...rows
      .filter(r => r.providerType !== 'BAILEYS')
      .map((r) => {
        const type = CHANNEL_TYPES[r.providerType] || 'whatsapp';
        const connected = r.status === 'CONNECTED' && !(type === 'webchat' && r.settings?.enabled === false)
          && !require('../tiktok/tiktok.authorization').needsReconnect(r); // TikTok's approval ended
        return { id: r.id, type, name: r.name || r.displayPhoneNumber || r.phoneNumber || null, connected, path: CONNECT_PAGES[type] };
      })
  ];
  // No QR number yet: whoever may use every number is shown where to link one
  if (hasQr && allChannels && !qrRows.length) {
    list.unshift({ id: null, type: 'whatsapp_qr', name: null, connected: false, path: CONNECT_PAGES.whatsapp_qr });
  }
  return list;
}

/** Live Chat conversations and messages of the period (and the one before, to compare) */
async function conversationsOf(tenantId, rows, period, timezone, channelIds) {
  const { start, end, prevStart } = period;
  const liveRows = rows.filter(r => LIVE_CHAT_PROVIDERS.includes(r.providerType));
  const typeOf = Object.fromEntries(liveRows.map(r => [r.id, CHANNEL_TYPES[r.providerType] || 'whatsapp']));

  // Only conversations with a message since the previous period started can count
  const threads = liveRows.length
    ? await ChatThread.find({ tenantId, channelId: { $in: liveRows.map(r => r.id) }, lastMessageAt: { $gte: prevStart } })
      .select('_id channelId createdAt').lean()
    : [];
  // Newest first so a capped result keeps the current period, then back to chronological order
  const messages = threads.length
    ? (await ChatMessage.aggregate([
      { $match: { threadId: { $in: threads.map(t => t._id) }, createdAt: { $gte: prevStart, $lt: end } } },
      { $sort: { createdAt: -1 } },
      { $limit: MAX_ROWS },
      {
        $project: {
          threadId: 1, direction: 1, isInternal: 1, isAutomated: 1, senderId: 1, source: 1, createdAt: 1,
          isRating: { $regexMatch: { input: { $ifNull: ['$content', ''] }, regex: '^\\[العميل قام بتقييم' } }
        }
      }
    ]).allowDiskUse(true)).reverse()
    : [];

  const inbound = messages.filter(m => m.direction === 'INBOUND' && !m.isRating);
  const outbound = messages.filter(m => m.direction === 'OUTBOUND' && !m.isInternal);
  const inPeriod = (list) => list.filter(m => between(m.createdAt, start, end));
  const inPrevious = (list) => list.filter(m => between(m.createdAt, prevStart, start));

  const newThreads = threads.filter(t => between(t.createdAt, start, end));
  const prevNew = threads.filter(t => between(t.createdAt, prevStart, start)).length;
  const byType = {};
  for (const t of newThreads) {
    const type = typeOf[String(t.channelId)] || 'whatsapp';
    byType[type] = (byType[type] || 0) + 1;
  }

  const { pairs, waiting } = responseTimes(messages);
  const reply = avg(pairs.filter(p => between(p.at, start, end)).map(p => p.ms));
  const prevReply = avg(pairs.filter(p => between(p.at, prevStart, start)).map(p => p.ms));

  // Messages sent through the API / the send pages (both kinds of WhatsApp numbers): the chart's "sent" too
  const apiLogs = await prisma.messageLog.findMany({
    where: { tenantId, status: { not: 'QUEUED' }, createdAt: { gte: start, lt: end }, ...(channelIds && { channelId: { in: channelIds } }) },
    select: { createdAt: true },
    take: MAX_ROWS
  });

  const days = Object.fromEntries(keysOf(period, timezone).map(date => [date, { date, inbound: 0, outbound: 0 }]));
  const count = (list, key) => {
    for (const m of list) {
      const day = days[shiftService.localClock(timezone, m.createdAt).date];
      if (day) day[key]++;
    }
  };
  count(inPeriod(inbound), 'inbound');
  count(inPeriod(outbound), 'outbound');
  count(apiLogs, 'outbound');

  const customerMessages = inPeriod(inbound).length;
  const daily = Object.values(days);
  return {
    hasLiveChat: liveRows.length > 0,
    new: newThreads.length,
    newChange: change(newThreads.length, prevNew),
    byChannel: Object.entries(byType).map(([type, n]) => ({ type, count: n })).sort((a, b) => b.count - a.count),
    customerMessages,
    customerMessagesChange: change(customerMessages, inPrevious(inbound).length),
    // Conversations whose customer wrote last during the period and still waits for a person
    awaitingReply: [...waiting.values()].filter(at => between(at, start, end)).length,
    avgReplyMinutes: minutes(reply),
    avgReplyChange: change(reply, prevReply),
    // "Sent" on this page is the chart's: the rows add up to it
    perDay: perDayOf(daily.reduce((sum, d) => sum + d.outbound, 0), daily.map(d => ({ date: d.date, sent: d.outbound })), period.days),
    daily
  };
}

/** Money the customers paid through the payment links (the business's own gateway), in the gateway's mode */
async function paymentsOf(tenantId, { start, end, prevStart }) {
  const gw = await PaymentGateway.findOne({ tenantId }).select('provider live currency').lean();
  if (!gw) return { connected: false };
  const live = !!gw.live;
  const paidBetween = (from, to) => PaymentLink.aggregate([
    { $match: { tenantId, status: 'paid', live, paidAt: { $gte: from, $lt: to } } },
    { $group: { _id: '$currency', total: { $sum: '$amount' }, count: { $sum: 1 } } }
  ]);
  const [cur, prev, open] = await Promise.all([
    paidBetween(start, end),
    paidBetween(prevStart, start),
    // Open now, whatever the period (a period picked in the past ends before today)
    PaymentLink.countDocuments({ tenantId, live, status: { $in: OPEN_LINK }, expiresAt: { $gt: new Date() } })
  ]);
  const currency = gw.currency || 'SAR';
  const main = cur.find(r => r._id === currency) || { total: 0, count: 0 };
  const prevMain = prev.find(r => r._id === currency) || { total: 0 };
  return {
    connected: true,
    live,
    currency,
    collected: round(main.total, 3),
    paidCount: main.count,
    collectedChange: change(main.total, prevMain.total),
    // Links paid in a currency the gateway used before
    otherCurrencies: cur.filter(r => r._id !== currency).map(r => ({ currency: r._id, total: round(r.total, 3), count: r.count })),
    openLinks: open
  };
}

async function walletOf(tenantId, tenant, { start, end, prevStart }) {
  const spentBetween = async (from, to) => {
    const sum = await prisma.walletTransaction.aggregate({
      where: { tenantId, type: { in: SPEND_TYPES }, createdAt: { gte: from, lt: to } },
      _sum: { amount: true }
    });
    return Math.max(0, -(sum?._sum?.amount || 0));
  };
  const [spent, prevSpent] = await Promise.all([spentBetween(start, end), spentBetween(prevStart, start)]);
  return {
    balance: round(tenant?.walletBalance || 0, 2),
    currency: tenant?.currency || 'SAR',
    spent: round(spent, 2),
    spentChange: change(spent, prevSpent)
  };
}

/**
 * The home page's numbers.
 * days: 7 / 30 / 90, or from / to: whole local days ("YYYY-MM-DD", both included; see utils/zonedDay dayRange)
 * member: { isOwner, perms (sub-user permissions), channelIds (null = every number) }
 */
async function overview(tenantId, { days, from, to, member = {} } = {}) {
  const { isOwner = true, perms = {}, channelIds = null } = member;
  const can = (permission) => isOwner || !!perms[permission];

  const [tenant, features, timezone, rows] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { walletBalance: true, currency: true } }),
    entitlementService.getTenantFeatures(tenantId).catch(() => []),
    shiftService.getTimezone(tenantId),
    prisma.whatsAppChannel.findMany({
      where: { tenantId, ...(channelIds && { id: { in: channelIds } }) },
      select: { id: true, providerType: true, name: true, status: true, phoneNumber: true, displayPhoneNumber: true, settings: true },
      orderBy: { createdAt: 'asc' }
    })
  ]);
  // Picked days are the account's local days (its timezone)
  const period = dayRange({ from, to }, timezone) || periodOf(days);
  const hasQr = QR_FEATURES.some(f => features.includes(f));
  const hasMeta = META_FEATURES.some(f => features.includes(f));
  const analytics = can('can_view_analytics');

  const [conversations, payments, wallet] = await Promise.all([
    analytics ? conversationsOf(tenantId, rows, period, timezone, channelIds) : null,
    can('can_manage_settings') ? paymentsOf(tenantId, period) : null,
    can('can_view_billing') ? walletOf(tenantId, tenant, period) : null
  ]);

  return {
    period: {
      days: period.days, start: period.start, end: period.end, timezone, presets: PERIODS,
      ...(period.custom && { from: period.from, to: period.to })
    },
    channels: channelList(rows, tenant, { hasQr, allChannels: !channelIds }),
    conversations,
    payments,
    wallet,
    // The pages this person can open from here
    pages: {
      liveChat: can('can_view_live_chat'),
      connect: can('can_manage_settings'),
      metaAnalytics: analytics && hasMeta,
      qrAnalytics: analytics && hasQr,
      ticketAnalytics: analytics && (hasMeta || features.includes('LIVE_CHAT')),
      payments: can('can_manage_settings'),
      billing: can('can_view_billing')
    }
  };
}

module.exports = { overview, PERIODS };
