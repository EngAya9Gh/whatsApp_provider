const { LIVE_CHAT_PROVIDERS } = require('../channels/channel.kinds');
const prisma = require('../../config/prisma');
const ChatThread = require('../../models/mongo/ChatThread');
const ChatMessage = require('../../models/mongo/ChatMessage');
const ChatTag = require('../../models/mongo/ChatTag');
const CampaignDelivery = require('../../models/mongo/CampaignDelivery');
const metaAnalytics = require('../meta/meta.analytics');
const shiftService = require('../workforce/shift.service');
const { localClock } = require('../workforce/shift.service');
const chatStageService = require('../chat/chat.stage.service');
const billingService = require('../billing/billing.service');
const { dayRange } = require('../../utils/zonedDay');

const DAY_MS = 24 * 60 * 60 * 1000;
// Safety cap on rows pulled into memory for one report
const MAX_ROWS = 300000;
const META_CAMPAIGN_TYPES = ['META', 'META_CLOUD'];

// ─── Helpers ──────────────────────────────────────────────────
function buildRange(days) {
  const n = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
  const end = new Date();
  const start = new Date(end.getTime() - n * DAY_MS);
  const prevStart = new Date(start.getTime() - n * DAY_MS);
  return { days: n, start, end, prevStart };
}

/** The period of a report: whole local days a person picked (from / to), else the last `days` days */
const rangeOf = ({ days, from, to }, timezone) => dayRange({ from, to }, timezone) || buildRange(days);

/** What the response says about its period (a picked one also gives its first and last day) */
const rangeInfo = (range, timezone) => ({
  days: range.days, start: range.start, end: range.end, timezone,
  ...(range.custom && { from: range.from, to: range.to })
});

const between = (date, from, to) => !!date && date >= from && date < to;
const avg = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const round = (n, digits = 1) => (n === null || n === undefined || Number.isNaN(n) ? null : Math.round(n * 10 ** digits) / 10 ** digits);
const pct = (part, total) => (total ? round((part / total) * 100) : null);
/** % change vs previous period (null when there is nothing to compare with) */
const delta = (current, previous) => (previous && current !== null && current !== undefined ? round(((current - previous) / previous) * 100) : null);
const median = (list) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
// Two decimals (under a second) so short response times show in seconds
const minutes = (ms) => (ms === null ? null : round(ms / 60000, 2));
const hours = (ms) => (ms === null ? null : round(ms / 3600000));

/** Every local date ("YYYY-MM-DD") of the period, oldest first */
function dateKeys(timezone, start, end) {
  const keys = [];
  for (let t = start.getTime(); t < end.getTime() + DAY_MS; t += DAY_MS) {
    const key = localClock(timezone, new Date(Math.min(t, end.getTime()))).date;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** The days of a picked period are exactly its dates; a preset covers the part-days at both ends too */
const keysOf = (range, timezone) => range.dates || dateKeys(timezone, range.start, range.end);

/**
 * The daily sending average of a period: what the page counts as sent, divided by the days of the period (a
 * picked period counts its calendar days, a preset its n), and the busiest of the daily rows.
 * rows: [{ date, sent }]
 */
function perDayOf(totalSent, rows, days) {
  const peak = rows.reduce((best, r) => (r.sent > (best ? best.sent : 0) ? r : best), null);
  return { days, avgSent: round(totalSent / days), peak: peak ? { date: peak.date, sent: peak.sent } : null };
}

const emptyHeatmap = () => Array.from({ length: 7 }, () => Array(24).fill(0));

function addToHeatmap(heatmap, timezone, date) {
  const clock = localClock(timezone, date);
  heatmap[clock.weekday][Math.floor(clock.minutes / 60)]++;
}

/**
 * Human response times: from the first unanswered customer message in a conversation to the next reply
 * written by the team (internal notes and automations do not count).
 * While a WhatsApp flow or its AI agent is answering, the customer is not waiting for the team; when the
 * flow hands the chat to a person (its hand-off note), the wait starts at that moment.
 * Returns { pairs: [{ ms, senderId, at }], waiting: Map(threadId → time the customer started waiting) }
 */
function responseTimes(messagesAsc) {
  const waits = new Map(); // threadId → { at, handoff }
  const pairs = [];
  for (const m of messagesAsc) {
    const key = String(m.threadId);
    const wait = waits.get(key);
    if (m.direction === 'INBOUND') {
      if (!m.isRating && !wait) waits.set(key, { at: m.createdAt, handoff: false });
    } else if (m.source === 'FLOW_HANDOFF') {
      if (!wait?.handoff) waits.set(key, { at: m.createdAt, handoff: true });
    } else if (m.source === 'FLOW' || m.source === 'FLOW_AI') {
      // The flow answered; a message it sends after handing off does not cancel the wait for a person
      if (wait && !wait.handoff) waits.delete(key);
    } else if (!m.isInternal && !m.isAutomated && wait) {
      pairs.push({ ms: m.createdAt - wait.at, senderId: m.senderId || null, at: m.createdAt });
      waits.delete(key);
    }
  }
  const waiting = new Map([...waits].map(([key, w]) => [key, w.at]));
  return { pairs, waiting };
}

// Ticket timing (see getTicketAnalytics)
const VIA_KEYS = ['OPEN', 'REPLY', 'ROUTING', 'MANUAL', 'SELF', 'FLOW'];
const PEOPLE_PICKUPS = ['OPEN', 'REPLY', 'SELF', 'MANUAL'];
const pickupMs = (t) => (t.firstAssignedAt && t.readyAt ? Math.max(0, t.firstAssignedAt - t.readyAt) : null);
const firstReplyMs = (t) => (t.firstResponseAt ? Math.max(0, t.firstResponseAt - (t.readyAt || t.createdAt)) : null);
const openMs = (t) => (t.firstOpenedAt && t.readyAt ? Math.max(0, t.firstOpenedAt - t.readyAt) : null);

/**
 * allowedIds: the numbers an employee limited to some numbers may see (null = every number). Asking for another
 * number is refused, as everywhere else.
 */
function assertAllowed(channelId, allowedIds) {
  if (channelId && allowedIds && !allowedIds.map(String).includes(String(channelId))) {
    throw { status: 403, message: 'You do not have access to this number', code: 'CHANNEL_NOT_ALLOWED' };
  }
}

class AnalyticsService {
  // ═══════════════════════════════════════════════════════════
  // Meta (Cloud API) analytics: conversations, tickets, team, stages
  // ═══════════════════════════════════════════════════════════
  async getMetaAnalytics(tenantId, { days, from, to, channelId, allowedIds = null } = {}) {
    assertAllowed(channelId, allowedIds);
    const timezone = await shiftService.getTimezone(tenantId);
    const range = rangeOf({ days, from, to }, timezone);
    const { start, end, prevStart } = range;

    const metaChannels = await prisma.whatsAppChannel.findMany({
      where: { tenantId, providerType: 'META_CLOUD', ...(allowedIds && { id: { in: allowedIds.map(String) } }) },
      select: { id: true, name: true, phoneNumber: true, displayPhoneNumber: true }
    });
    const channelIds = channelId ? metaChannels.filter(c => c.id === channelId).map(c => c.id) : metaChannels.map(c => c.id);

    const threads = await ChatThread.find({ tenantId, channelId: { $in: channelIds } })
      .select('_id channelId createdAt lastMessageAt stageId tagIds stageHistory')
      .lean();

    // Newest first so a capped result keeps the current period, then back to chronological order
    const messages = (await ChatMessage.aggregate([
      { $match: { threadId: { $in: threads.map(t => t._id) }, createdAt: { $gte: prevStart, $lt: end } } },
      { $sort: { createdAt: -1 } },
      { $limit: MAX_ROWS },
      {
        $project: {
          threadId: 1, direction: 1, type: 1, status: 1, isInternal: 1, isAutomated: 1, senderId: 1, source: 1, createdAt: 1,
          isRating: { $regexMatch: { input: { $ifNull: ['$content', ''] }, regex: '^\\[العميل قام بتقييم' } }
        }
      }
    ]).allowDiskUse(true)).reverse();

    const cur = messages.filter(m => between(m.createdAt, start, end));
    const prev = messages.filter(m => between(m.createdAt, prevStart, start));
    const inbound = (list) => list.filter(m => m.direction === 'INBOUND' && !m.isRating);
    const outbound = (list) => list.filter(m => m.direction === 'OUTBOUND' && !m.isInternal);

    const curIn = inbound(cur);
    const curOut = outbound(cur);
    const prevIn = inbound(prev);
    const prevOut = outbound(prev);

    const { pairs, waiting } = responseTimes(messages);
    const curPairs = pairs.filter(p => between(p.at, start, end));
    const prevPairs = pairs.filter(p => between(p.at, prevStart, start));
    const awaitingReply = [...waiting.values()].filter(at => between(at, start, end)).length;

    const newConv = threads.filter(t => between(t.createdAt, start, end)).length;
    const prevNewConv = threads.filter(t => between(t.createdAt, prevStart, start)).length;

    // Daily series & heatmap (tenant timezone)
    const keys = keysOf(range, timezone);
    const daily = Object.fromEntries(keys.map(k => [k, { date: k, inbound: 0, outbound: 0 }]));
    const heatmap = emptyHeatmap();
    for (const m of curIn) {
      const key = localClock(timezone, m.createdAt).date;
      if (daily[key]) daily[key].inbound++;
      addToHeatmap(heatmap, timezone, m.createdAt);
    }
    for (const m of curOut) {
      const key = localClock(timezone, m.createdAt).date;
      if (daily[key]) daily[key].outbound++;
    }

    // ─── Messages sent through the API / "Send Meta message" page (MessageLog) ───
    const apiLogs = await prisma.messageLog.findMany({
      where: { tenantId, channelId: { in: channelIds }, createdAt: { gte: prevStart, lt: end } },
      select: { status: true, deliveryStatus: true, createdAt: true },
      take: MAX_ROWS
    });
    const curApi = apiLogs.filter(l => between(l.createdAt, start, end) && l.status !== 'QUEUED');
    const prevApi = apiLogs.filter(l => between(l.createdAt, prevStart, start) && l.status !== 'QUEUED');
    for (const l of curApi) {
      const key = localClock(timezone, l.createdAt).date;
      if (daily[key]) daily[key].outbound++;
    }

    // ─── Tickets ───
    const ticketScope = { tenantId, ...(channelId ? { channelId } : { channelId: { in: channelIds } }) };
    const [tickets, openNow] = await Promise.all([
      prisma.ticket.findMany({
        where: { ...ticketScope, OR: [{ createdAt: { gte: prevStart } }, { resolvedAt: { gte: prevStart } }] },
        select: { id: true, status: true, createdAt: true, resolvedAt: true, rating: true, assignedToId: true },
        take: MAX_ROWS
      }),
      prisma.ticket.count({ where: { ...ticketScope, status: 'OPEN' } })
    ]);
    const ticketStats = (from, to) => {
      const opened = tickets.filter(t => between(t.createdAt, from, to));
      const closed = tickets.filter(t => between(t.resolvedAt, from, to));
      const rated = closed.filter(t => t.rating);
      return {
        opened: opened.length,
        closed: closed.length,
        avgResolutionHours: hours(avg(closed.map(t => t.resolvedAt - t.createdAt))),
        avgRating: round(avg(rated.map(t => t.rating))),
        ratedCount: rated.length,
        ratingDistribution: [1, 2, 3, 4, 5].map(r => rated.filter(t => t.rating === r).length)
      };
    };
    const curTickets = ticketStats(start, end);
    const prevTickets = ticketStats(prevStart, start);

    // ─── Team ───
    const [members, onShift] = await Promise.all([
      prisma.subUser.findMany({ where: { tenantId }, select: { id: true, name: true, isActive: true }, orderBy: { name: 'asc' } }),
      shiftService.getOnShiftUserIds(tenantId)
    ]);
    const onShiftSet = new Set(onShift);
    const agents = members.map(member => {
      const assigned = tickets.filter(t => t.assignedToId === member.id && between(t.createdAt, start, end));
      const closed = tickets.filter(t => t.assignedToId === member.id && between(t.resolvedAt, start, end));
      const rated = closed.filter(t => t.rating);
      const responses = curPairs.filter(p => p.senderId === member.id);
      return {
        id: member.id,
        name: member.name,
        isActive: member.isActive,
        onShiftNow: onShiftSet.has(member.id),
        ticketsAssigned: assigned.length,
        ticketsClosed: closed.length,
        avgRating: round(avg(rated.map(t => t.rating))),
        avgResolutionHours: hours(avg(closed.map(t => t.resolvedAt - t.createdAt))),
        messagesSent: curOut.filter(m => m.senderId === member.id).length,
        avgResponseMinutes: minutes(avg(responses.map(p => p.ms)))
      };
    }).sort((a, b) => b.ticketsClosed - a.ticketsClosed || b.messagesSent - a.messagesSent);

    // ─── Customer stages & tags ───
    const stageConfig = await chatStageService.getConfig(tenantId);
    let stages = null;
    if (stageConfig.enabled && stageConfig.stages.length > 0) {
      const scoped = threads.filter(t => chatStageService.isActiveForChannel(stageConfig, t.channelId));
      stages = {
        noStage: scoped.filter(t => !t.stageId).length,
        list: stageConfig.stages.map(stage => ({
          ...stage,
          current: scoped.filter(t => t.stageId === stage.id).length,
          // Conversations that moved into this stage during the period
          entered: scoped.filter(t => (t.stageHistory || []).some(h => h.stageId === stage.id && between(new Date(h.changedAt), start, end))).length
        }))
      };
    }
    const tags = (await ChatTag.find({ tenantId }).sort({ sortOrder: 1 }).lean()).map(tag => {
      const id = tag._id.toString();
      return { id, name: tag.name, color: tag.color, count: threads.filter(t => (t.tagIds || []).includes(id)).length };
    });

    // ─── Meta campaigns ───
    const campaignWhere = {
      tenantId,
      campaignType: { in: META_CAMPAIGN_TYPES },
      createdAt: { gte: start, lt: end },
      ...(channelId ? { channelId } : allowedIds ? { channelId: { in: channelIds } } : {})
    };
    const [campaigns, targetStatuses] = await Promise.all([
      prisma.campaign.findMany({
        where: campaignWhere,
        select: { id: true, name: true, status: true, createdAt: true, metaCategory: true, _count: { select: { targets: true, interactions: true } } },
        orderBy: { createdAt: 'desc' }
      }),
      prisma.campaignTarget.groupBy({ by: ['status'], where: { campaign: campaignWhere }, _count: { _all: true } })
    ]);
    const targetCount = (status) => targetStatuses.filter(t => t.status === status).reduce((s, t) => s + t._count._all, 0);
    const campaignSent = targetCount('SENT') + targetCount('DELIVERED') + targetCount('READ');

    const prevCampaignTargets = await prisma.campaignTarget.groupBy({
      by: ['status'],
      where: { campaign: { ...campaignWhere, createdAt: { gte: prevStart, lt: start } } },
      _count: { _all: true }
    });
    const prevCampaignSent = prevCampaignTargets.filter(t => ['SENT', 'DELIVERED', 'READ'].includes(t.status)).reduce((s, t) => s + t._count._all, 0);

    // Delivered / read are only known for campaign messages sent since delivery tracking exists
    const deliveryRows = campaigns.length
      ? await CampaignDelivery.aggregate([
        { $match: { tenantId, campaignId: { $in: campaigns.map(c => c.id) } } },
        { $group: { _id: { campaignId: '$campaignId', status: '$status' }, n: { $sum: 1 } } }
      ])
      : [];
    const deliveryCount = (statuses, campaignId = null) => deliveryRows
      .filter(r => statuses.includes(r._id.status) && (!campaignId || r._id.campaignId === campaignId))
      .reduce((sum, r) => sum + r.n, 0);
    const campaignTracked = deliveryCount(['sent', 'delivered', 'read', 'failed']);

    // ─── Everything we sent, by source ───
    const isApiDelivered = (l) => l.deliveryStatus === 'delivered' || l.deliveryStatus === 'read';
    const isApiFailed = (l) => l.status === 'FAILED' || l.deliveryStatus === 'failed';
    const sources = [
      {
        key: 'chat',
        sent: curOut.length,
        delivered: curOut.filter(m => m.status === 'DELIVERED' || m.status === 'READ').length,
        read: curOut.filter(m => m.status === 'READ').length,
        failed: curOut.filter(m => m.status === 'FAILED').length,
        tracked: curOut.length
      },
      {
        key: 'api',
        sent: curApi.length,
        delivered: curApi.filter(isApiDelivered).length,
        read: curApi.filter(l => l.deliveryStatus === 'read').length,
        failed: curApi.filter(isApiFailed).length,
        tracked: curApi.length
      },
      {
        key: 'campaigns',
        sent: campaignSent + targetCount('FAILED'),
        delivered: campaignTracked ? deliveryCount(['delivered', 'read']) : null,
        read: campaignTracked ? deliveryCount(['read']) : null,
        failed: targetCount('FAILED'),
        tracked: campaignTracked
      }
    ];
    const tracked = sources.reduce((s, x) => s + x.tracked, 0);
    const delivered = sources.reduce((s, x) => s + (x.delivered || 0), 0);
    const read = sources.reduce((s, x) => s + (x.read || 0), 0);
    const failed = sources.reduce((s, x) => s + x.failed, 0);
    const totalSent = sources.reduce((s, x) => s + x.sent, 0);
    const prevTotalSent = prevOut.length + prevApi.length + prevCampaignSent + prevCampaignTargets.filter(t => t.status === 'FAILED').reduce((s, t) => s + t._count._all, 0);

    // Latest activity on the Meta numbers, whatever the period — explains an empty period
    const [lastApi, lastCampaign] = await Promise.all([
      prisma.messageLog.findFirst({ where: { tenantId, channelId: { in: channelIds } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      prisma.campaign.findFirst({ where: { tenantId, campaignType: { in: META_CAMPAIGN_TYPES }, ...(channelId ? { channelId } : allowedIds ? { channelId: { in: channelIds } } : {}) }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } })
    ]);
    const lastChat = threads.reduce((max, t) => (t.lastMessageAt && (!max || t.lastMessageAt > max) ? t.lastMessageAt : max), null);

    // Meta's own counts (covers messages sent outside this platform too); credentials never leave the server
    const credentialChannels = await prisma.whatsAppChannel.findMany({
      where: { tenantId, id: { in: channelIds } },
      select: { metaWabaId: true, metaAccessToken: true }
    });
    const metaReported = await metaAnalytics.fetchForChannels(credentialChannels, start, end)
      .catch(err => ({ available: false, reason: 'META_ERROR', message: err.message }));

    return {
      range: rangeInfo(range, timezone),
      channels: metaChannels,
      metaReported,
      coverage: {
        metaChannels: metaChannels.length,
        lastApiMessageAt: lastApi?.createdAt || null,
        lastCampaignAt: lastCampaign?.createdAt || null,
        lastChatAt: lastChat
      },
      truncated: messages.length >= MAX_ROWS,
      conversations: {
        new: newConv,
        newChange: delta(newConv, prevNewConv),
        active: new Set(cur.map(m => String(m.threadId))).size,
        awaitingReply,
        inbound: curIn.length,
        inboundChange: delta(curIn.length, prevIn.length),
        outbound: curOut.length,
        outboundChange: delta(curOut.length, prevOut.length),
        templatesSent: curOut.filter(m => m.type === 'TEMPLATE').length,
        automated: curOut.filter(m => m.isAutomated).length,
        avgResponseMinutes: minutes(avg(curPairs.map(p => p.ms))),
        medianResponseMinutes: minutes(median(curPairs.map(p => p.ms))),
        avgResponseChange: delta(avg(curPairs.map(p => p.ms)), avg(prevPairs.map(p => p.ms)))
      },
      // Rates use only messages whose Meta status we can follow
      delivery: {
        sent: tracked,
        delivered,
        read,
        failed,
        deliveredRate: pct(delivered, tracked),
        readRate: pct(read, tracked),
        failedRate: pct(failed, tracked)
      },
      sent: {
        total: totalSent,
        change: delta(totalSent, prevTotalSent),
        bySource: sources
      },
      // The daily rows leave campaigns out (they count by the campaign's creation, not by the day each message went
      // out), so they add up to less than the "Messages sent" total: the average divides that total, and the
      // busiest day comes from the rows
      perDay: perDayOf(totalSent, keys.map(k => ({ date: k, sent: daily[k].outbound })), range.days),
      daily: keys.map(k => daily[k]),
      heatmap,
      tickets: {
        ...curTickets,
        openNow,
        openedChange: delta(curTickets.opened, prevTickets.opened),
        closedChange: delta(curTickets.closed, prevTickets.closed),
        resolutionChange: delta(curTickets.avgResolutionHours, prevTickets.avgResolutionHours),
        ratingChange: delta(curTickets.avgRating, prevTickets.avgRating)
      },
      agents,
      stages,
      tags,
      campaigns: {
        count: campaigns.length,
        targets: targetStatuses.reduce((s, t) => s + t._count._all, 0),
        sent: campaignSent,
        failed: targetCount('FAILED'),
        read: campaignTracked ? deliveryCount(['read']) : null,
        interactions: campaigns.reduce((s, c) => s + c._count.interactions, 0),
        list: campaigns.slice(0, 10).map(c => {
          const trackedHere = deliveryCount(['sent', 'delivered', 'read', 'failed'], c.id);
          return {
            id: c.id, name: c.name, status: c.status, createdAt: c.createdAt, category: c.metaCategory,
            targets: c._count.targets, interactions: c._count.interactions,
            delivered: trackedHere ? deliveryCount(['delivered', 'read'], c.id) : null,
            read: trackedHere ? deliveryCount(['read'], c.id) : null
          };
        })
      }
    };
  }

  // ═══════════════════════════════════════════════════════════
  // Tickets: how fast they are taken and answered, and by whom
  // ═══════════════════════════════════════════════════════════
  /**
   * opening      ready → a team member first opened the conversation (or replied), whatever the
   *              take-on setting, and also when routing had already assigned it
   * pick-up      ready (opened, or handed over by a flow) → first taken by a team member
   *              (opening the chat, first reply, "take", or assigned by hand; automatic routing is instant
   *              and is shown in "how tickets were taken" instead)
   * first reply  ready → the first reply a person wrote to the customer
   * Times in minutes with two decimals, so the dashboard can show seconds.
   */
  async getTicketAnalytics(tenantId, { days, from, to, channelId, allowedIds = null } = {}) {
    assertAllowed(channelId, allowedIds);
    const timezone = await shiftService.getTimezone(tenantId);
    const range = rangeOf({ days, from, to }, timezone);
    const { start, end, prevStart } = range;

    const channels = await prisma.whatsAppChannel.findMany({
      where: { tenantId, providerType: { in: LIVE_CHAT_PROVIDERS }, ...(allowedIds && { id: { in: allowedIds.map(String) } }) },
      select: { id: true, name: true, phoneNumber: true, displayPhoneNumber: true }
    });
    const channelIds = channelId ? channels.filter(c => c.id === channelId).map(c => c.id) : channels.map(c => c.id);
    const scope = { tenantId, channelId: { in: channelIds } };
    const select = {
      id: true, status: true, createdAt: true, resolvedAt: true, rating: true, assignedToId: true, categoryId: true,
      readyAt: true, firstAssignedAt: true, assignedVia: true, firstResponseAt: true, firstOpenedAt: true, firstOpenedById: true
    };

    const [tickets, active, members, onShift, categories] = await Promise.all([
      prisma.ticket.findMany({
        where: { ...scope, OR: [{ createdAt: { gte: prevStart } }, { resolvedAt: { gte: prevStart } }, { firstAssignedAt: { gte: prevStart } }, { firstOpenedAt: { gte: prevStart } }, { firstResponseAt: { gte: prevStart } }] },
        select,
        take: MAX_ROWS
      }),
      prisma.ticket.findMany({ where: { ...scope, status: { in: ['OPEN', 'PENDING'] } }, select, take: MAX_ROWS }),
      prisma.subUser.findMany({ where: { tenantId }, select: { id: true, name: true, isActive: true }, orderBy: { name: 'asc' } }),
      shiftService.getOnShiftUserIds(tenantId),
      prisma.ticketCategory.findMany({ where: { tenantId }, select: { id: true, name: true } })
    ]);

    const statsOf = (list, from, to) => {
      const opened = list.filter(t => between(t.createdAt, from, to));
      const closed = list.filter(t => between(t.resolvedAt, from, to));
      const picked = list.filter(t => between(t.firstAssignedAt, from, to) && PEOPLE_PICKUPS.includes(t.assignedVia)).map(pickupMs).filter(ms => ms !== null);
      const replied = list.filter(t => between(t.firstResponseAt, from, to)).map(firstReplyMs).filter(ms => ms !== null);
      const looked = list.filter(t => between(t.firstOpenedAt, from, to)).map(openMs).filter(ms => ms !== null);
      const rated = closed.filter(t => t.rating);
      return {
        opened: opened.length,
        closed: closed.length,
        openedByTeamCount: looked.length,
        avgOpenMinutes: minutes(avg(looked)),
        medianOpenMinutes: minutes(median(looked)),
        pickedCount: picked.length,
        avgPickupMinutes: minutes(avg(picked)),
        medianPickupMinutes: minutes(median(picked)),
        repliedCount: replied.length,
        avgFirstReplyMinutes: minutes(avg(replied)),
        medianFirstReplyMinutes: minutes(median(replied)),
        avgResolutionHours: hours(avg(closed.map(t => t.resolvedAt - t.createdAt))),
        avgRating: round(avg(rated.map(t => t.rating))),
        ratedCount: rated.length
      };
    };
    const cur = statsOf(tickets, start, end);
    const prev = statsOf(tickets, prevStart, start);

    const now = Date.now();
    const unassigned = active.filter(t => !t.assignedToId);
    const longestWaitMs = unassigned.length ? Math.max(...unassigned.map(t => now - (t.readyAt || t.createdAt))) : null;

    // How tickets first got an owner in this period
    const takenInPeriod = tickets.filter(t => between(t.firstAssignedAt, start, end));
    const howTaken = VIA_KEYS.map(key => ({ key, count: takenInPeriod.filter(t => t.assignedVia === key).length })).filter(v => v.count > 0);

    const onShiftSet = new Set(onShift);
    const agents = members.map(member => {
      const mine = tickets.filter(t => t.assignedToId === member.id);
      const s = statsOf(mine, start, end);
      // Opening is theirs when they were the first to open it, whoever got the ticket
      const looked = tickets.filter(t => t.firstOpenedById === member.id && between(t.firstOpenedAt, start, end)).map(openMs).filter(ms => ms !== null);
      return {
        id: member.id,
        name: member.name,
        isActive: member.isActive,
        onShiftNow: onShiftSet.has(member.id),
        openNow: active.filter(t => t.assignedToId === member.id).length,
        taken: mine.filter(t => between(t.firstAssignedAt, start, end)).length,
        takenByOpening: mine.filter(t => between(t.firstAssignedAt, start, end) && t.assignedVia === 'OPEN').length,
        openedFirst: looked.length,
        avgOpenMinutes: minutes(avg(looked)),
        closed: s.closed,
        avgPickupMinutes: s.avgPickupMinutes,
        avgFirstReplyMinutes: s.avgFirstReplyMinutes,
        avgResolutionHours: s.avgResolutionHours,
        avgRating: s.avgRating
      };
    }).sort((a, b) => b.taken - a.taken || b.closed - a.closed);

    const openedNow = tickets.filter(t => between(t.createdAt, start, end));
    const categoryName = Object.fromEntries(categories.map(c => [c.id, c.name]));
    const byCategory = Object.entries(openedNow.reduce((acc, t) => {
      const key = t.categoryId && categoryName[t.categoryId] ? t.categoryId : 'none';
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {})).map(([id, count]) => ({ id, name: id === 'none' ? null : categoryName[id], count })).sort((a, b) => b.count - a.count);

    const keys = keysOf(range, timezone);
    const daily = Object.fromEntries(keys.map(k => [k, { date: k, opened: 0, closed: 0 }]));
    for (const t of tickets) {
      if (between(t.createdAt, start, end)) { const k = localClock(timezone, t.createdAt).date; if (daily[k]) daily[k].opened++; }
      if (between(t.resolvedAt, start, end)) { const k = localClock(timezone, t.resolvedAt).date; if (daily[k]) daily[k].closed++; }
    }

    return {
      range: rangeInfo(range, timezone),
      channels,
      summary: {
        ...cur,
        openedChange: delta(cur.opened, prev.opened),
        closedChange: delta(cur.closed, prev.closed),
        openChange: delta(cur.avgOpenMinutes, prev.avgOpenMinutes),
        pickupChange: delta(cur.avgPickupMinutes, prev.avgPickupMinutes),
        firstReplyChange: delta(cur.avgFirstReplyMinutes, prev.avgFirstReplyMinutes),
        resolutionChange: delta(cur.avgResolutionHours, prev.avgResolutionHours),
        ratingChange: delta(cur.avgRating, prev.avgRating),
        openNow: active.length,
        unassignedNow: unassigned.length,
        longestUnassignedMinutes: minutes(longestWaitMs)
      },
      howTaken,
      agents,
      byCategory,
      daily: Object.values(daily),
      // Pick-up times exist for tickets handled after this report was added
      tracked: [...tickets, ...active].some(t => t.firstAssignedAt || t.firstOpenedAt),
      truncated: tickets.length >= MAX_ROWS
    };
  }

  // ═══════════════════════════════════════════════════════════
  // Regular (QR / Baileys) analytics: API sends and campaigns
  // ═══════════════════════════════════════════════════════════
  /**
   * channelId: one QR number (null = every number the person may see); allowedIds: the numbers an employee
   * limited to some numbers may see (null = every number). Messages and campaigns from before numbers were kept
   * apart have no number: they count for the oldest number (qr.numbers analyticsScope).
   */
  async getQrAnalytics(tenantId, { days, from, to, channelId = null, allowedIds = null } = {}) {
    const timezone = await shiftService.getTimezone(tenantId);
    const range = rangeOf({ days, from, to }, timezone);
    const { start, end, prevStart } = range;
    const qrNumbers = require('../whatsapp/qr.numbers');
    const { ids, includeUnnumbered } = await qrNumbers.analyticsScope(tenantId, { channelId, allowedIds });
    const numbered = (extra = []) => [{ channelId: { in: ids } }, ...extra];
    const unnumbered = includeUnnumbered ? [{ channelId: null }] : [];

    // QR sends are logged on their QR number (or, from before, without a number)
    const qrScope = { tenantId, OR: numbered(unnumbered) };
    const logs = await prisma.messageLog.findMany({
      where: { ...qrScope, createdAt: { gte: prevStart, lt: end } },
      select: { status: true, messageType: true, createdAt: true, errorMessage: true, phone: true },
      orderBy: { createdAt: 'desc' },
      take: MAX_ROWS
    });
    const isSent = (l) => l.status !== 'FAILED' && l.status !== 'QUEUED';

    const cur = logs.filter(l => between(l.createdAt, start, end));
    const prev = logs.filter(l => between(l.createdAt, prevStart, start));
    const curSent = cur.filter(isSent).length;
    const curFailed = cur.filter(l => l.status === 'FAILED').length;
    const prevSent = prev.filter(isSent).length;

    const keys = keysOf(range, timezone);
    const daily = Object.fromEntries(keys.map(k => [k, { date: k, sent: 0, failed: 0 }]));
    const heatmap = emptyHeatmap();
    for (const l of cur) {
      const key = localClock(timezone, l.createdAt).date;
      if (daily[key]) daily[key][l.status === 'FAILED' ? 'failed' : 'sent']++;
      addToHeatmap(heatmap, timezone, l.createdAt);
    }

    const errorCounts = {};
    for (const l of cur.filter(x => x.status === 'FAILED')) {
      const reason = (l.errorMessage || 'Unknown error').slice(0, 120);
      errorCounts[reason] = (errorCounts[reason] || 0) + 1;
    }

    // ─── QR campaigns ───
    const campaignWhere = { tenantId, campaignType: 'BAILEYS', createdAt: { gte: start, lt: end }, OR: numbered(unnumbered) };
    const campaigns = await prisma.campaign.findMany({
      where: campaignWhere,
      select: { id: true, name: true, status: true, createdAt: true, _count: { select: { interactions: true } } },
      orderBy: { createdAt: 'desc' }
    });
    const perCampaign = campaigns.length
      ? await prisma.campaignTarget.groupBy({
        by: ['campaignId', 'status'],
        where: { campaignId: { in: campaigns.map(c => c.id) } },
        _count: { _all: true }
      })
      : [];
    const campaignRows = campaigns.map(c => {
      const rows = perCampaign.filter(r => r.campaignId === c.id);
      const count = (statuses) => rows.filter(r => statuses.includes(r.status)).reduce((s, r) => s + r._count._all, 0);
      const total = rows.reduce((s, r) => s + r._count._all, 0);
      const sent = count(['SENT', 'DELIVERED', 'READ']);
      return {
        id: c.id, name: c.name, status: c.status, createdAt: c.createdAt,
        total, sent, failed: count(['FAILED']), pending: total - sent - count(['FAILED']),
        interactions: c._count.interactions,
        responseRate: pct(c._count.interactions, sent)
      };
    });

    // The numbers this view can pick from (removed ones too: their history stays), and the one it shows
    const [baileysChannels, usage] = await Promise.all([
      prisma.whatsAppChannel.findMany({
        where: { tenantId, providerType: 'BAILEYS', ...(allowedIds && { id: { in: allowedIds } }) },
        select: { id: true, name: true, phoneNumber: true, status: true },
        orderBy: { createdAt: 'asc' }
      }),
      billingService.getUsage(tenantId)
    ]);
    const shown = baileysChannels.filter(c => ids.includes(c.id) && c.status !== qrNumbers.REMOVED);
    const one = channelId ? baileysChannels.find(c => c.id === String(channelId)) : null;

    return {
      range: rangeInfo(range, timezone),
      truncated: logs.length >= MAX_ROWS,
      channelId: channelId ? String(channelId) : null,
      connection: {
        status: one ? one.status : (shown.some(c => c.status === 'CONNECTED') ? 'CONNECTED' : 'DISCONNECTED'),
        phone: one ? one.phoneNumber || null : (shown.find(c => c.status === 'CONNECTED')?.phoneNumber || null),
        connected: shown.filter(c => c.status === 'CONNECTED').length,
        total: shown.length,
        channels: baileysChannels
      },
      // The plan's monthly message limit is the company's, whatever the number
      usage: { messagesSent: usage.messagesSent, messagesFailed: usage.messagesFailed, monthlyLimit: usage.monthlyLimit, unlimited: usage.unlimited, remaining: usage.remaining },
      messages: {
        total: cur.length,
        totalChange: delta(cur.length, prev.length),
        sent: curSent,
        sentChange: delta(curSent, prevSent),
        failed: curFailed,
        successRate: pct(curSent, cur.length),
        recipients: new Set(cur.map(l => l.phone)).size,
        byType: ['OTP', 'CUSTOM', 'INTERACTIVE', 'AUTO_REPLY'].map(type => ({ type, count: cur.filter(l => l.messageType === type).length }))
      },
      // The rows count every send that did not fail, a queued one too; the average divides the "Sent" total
      // (QR sends are logged once sent or failed, so the two agree in practice)
      perDay: perDayOf(curSent, keys.map(k => ({ date: k, sent: daily[k].sent })), range.days),
      daily: keys.map(k => daily[k]),
      heatmap,
      topErrors: Object.entries(errorCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([reason, count]) => ({ reason, count })),
      campaigns: {
        count: campaignRows.length,
        targets: campaignRows.reduce((s, c) => s + c.total, 0),
        sent: campaignRows.reduce((s, c) => s + c.sent, 0),
        failed: campaignRows.reduce((s, c) => s + c.failed, 0),
        interactions: campaignRows.reduce((s, c) => s + c.interactions, 0),
        list: campaignRows.slice(0, 10)
      }
    };
  }
}

module.exports = new AnalyticsService();
module.exports.responseTimes = responseTimes;
module.exports.ticketTiming = { pickupMs, firstReplyMs, openMs };
module.exports.dateKeys = dateKeys;
module.exports.keysOf = keysOf;
module.exports.perDayOf = perDayOf;
