// The event log of every company, for the admin (models/mongo/TenantEvent.js): written from anywhere in the
// app with record(), read by the admin dashboard (admin.routes.js: /tenants/:id/events and /events).
//
// record() never throws and never waits for a database that is not there: a failure to keep an event must not
// break what happened. The same event again within COLLAPSE_MS (same key) adds to the count of its row.
const mongoose = require('mongoose');
const logger = require('../../utils/logger');
const TenantEvent = require('../../models/mongo/TenantEvent');
const { redactText, redactValue } = require('../../utils/redact');

const DAY_MS = 24 * 60 * 60 * 1000;
const LEVELS = ['info', 'warn', 'error'];
const CATEGORIES = ['qr', 'meta', 'campaign', 'webhook', 'billing', 'account', 'admin', 'system'];
const MAX_PAGE = 200;

const retentionDays = () => Math.min(3650, Math.max(7, Number(process.env.TENANT_EVENTS_DAYS) || 180));
const collapseMs = () => Math.max(0, Number(process.env.TENANT_EVENTS_COLLAPSE_MS) || 10 * 60 * 1000);
const connected = () => mongoose.connection.readyState === 1;

/** Who did it, from an API request: owner, employee:<name>, api_key, admin:<email> (an admin inside the account) */
function actorOf(req) {
  if (!req) return null;
  if (req.impersonation?.by) return `admin:${req.impersonation.by}`;
  if (req.isApiKey) return 'api_key';
  if (req.isSubUser) return `employee:${req.subUser?.name || req.subUser?.id || '?'}`;
  return 'owner';
}

/**
 * Keeps one event. { tenantId, type, message } are required; level info|warn|error (info), category (the
 * start of the type: "qr" for qr.disconnected), channelId, data (details: secrets are hidden, long text cut),
 * actor, key (default tenant|type|channel: two events with the same key soon after are one row).
 * Resolves to the row, or null when it was not kept.
 */
async function record(event = {}) {
  try {
    const { tenantId, type } = event;
    if (!tenantId || !type || !event.message) return null;
    if (!connected()) return null; // no MongoDB in this process (a script, a test): nothing to keep it in
    const now = event.at ? new Date(event.at) : new Date();
    const level = LEVELS.includes(event.level) ? event.level : 'info';
    const channelId = event.channelId ? String(event.channelId) : null;
    const key = String(event.key || [tenantId, type, channelId || ''].join('|')).slice(0, 300);
    const fields = {
      level,
      message: redactText(String(event.message)).slice(0, 1000),
      data: event.data == null ? null : redactValue(event.data),
      actor: event.actor ? String(event.actor).slice(0, 120) : null,
      lastAt: now,
      expireAt: new Date(now.getTime() + retentionDays() * DAY_MS)
    };

    const window = collapseMs();
    if (window > 0) {
      const same = await TenantEvent.findOneAndUpdate(
        { key, lastAt: { $gte: new Date(now.getTime() - window) } },
        { $inc: { count: 1 }, $set: fields },
        { sort: { lastAt: -1 }, new: true, lean: true }
      );
      if (same) return same;
    }
    const row = await TenantEvent.create({
      tenantId: String(tenantId),
      category: CATEGORIES.includes(event.category) ? event.category : (String(type).split('.')[0] || 'system'),
      type: String(type).slice(0, 80),
      channelId,
      key,
      count: 1,
      firstAt: now,
      ...fields
    });
    return row.toObject();
  } catch (err) {
    logger.warn(`[Events] ${event?.type || 'event'} of tenant ${event?.tenantId} not kept: ${err.message}`);
    return null;
  }
}

// A page ends at its last row; the next page starts after it: "<lastAt ISO>_<id>"
const cursorOf = (row) => `${new Date(row.lastAt).toISOString()}_${row._id}`;
function afterCursor(cursor) {
  const [at, id] = String(cursor || '').split('_');
  const date = new Date(at);
  if (!at || Number.isNaN(date.getTime())) return null;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) return { lastAt: { $lt: date } };
  return { $or: [{ lastAt: { $lt: date } }, { lastAt: date, _id: { $lt: new mongoose.Types.ObjectId(id) } }] };
}

const view = (row) => ({
  id: String(row._id),
  tenantId: row.tenantId,
  level: row.level,
  category: row.category,
  type: row.type,
  channelId: row.channelId || null,
  message: row.message,
  data: row.data || null,
  actor: row.actor || null,
  count: row.count || 1,
  firstAt: row.firstAt,
  lastAt: row.lastAt
});

function whereOf({ tenantId, level, category, channelId, type, q, from, to } = {}) {
  const where = {};
  if (tenantId) where.tenantId = String(tenantId);
  const levels = String(level || '').split(',').filter(l => LEVELS.includes(l));
  if (levels.length) where.level = levels.length === 1 ? levels[0] : { $in: levels };
  if (CATEGORIES.includes(category)) where.category = category;
  if (channelId) where.channelId = String(channelId);
  if (type && /^[a-z_.]{2,80}$/.test(type)) where.type = type;
  const range = {};
  if (from && !Number.isNaN(new Date(from).getTime())) range.$gte = new Date(from);
  if (to && !Number.isNaN(new Date(to).getTime())) range.$lte = new Date(to);
  if (Object.keys(range).length) where.lastAt = range;
  // Search in the text: the characters are taken as they are, not as a pattern
  const text = typeof q === 'string' ? q.trim().slice(0, 100) : '';
  if (text) where.message = { $regex: text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  return where;
}

async function page(where, { cursor, limit } = {}) {
  const size = Math.min(MAX_PAGE, Math.max(1, Number(limit) || 50));
  const after = afterCursor(cursor);
  const filter = after ? { $and: [where, after] } : where;
  const rows = await TenantEvent.find(filter).sort({ lastAt: -1, _id: -1 }).limit(size + 1).lean();
  const items = rows.slice(0, size);
  return { items: items.map(view), nextCursor: rows.length > size ? cursorOf(items[items.length - 1]) : null };
}

/** One company's log, newest first: filters level (one, or several "warn,error"), category, channelId, type, q, from, to */
async function list(tenantId, filters = {}) {
  if (!tenantId) throw { status: 400, message: 'tenantId is required' };
  return page(whereOf({ ...filters, tenantId }), filters);
}

/** Every company's events (the warnings and errors unless a level is asked), each with the company's name */
async function listAll(filters = {}) {
  const result = await page(whereOf({ ...filters, level: filters.level || 'warn,error' }), filters);
  const ids = [...new Set(result.items.map(i => i.tenantId))];
  if (ids.length) {
    const prisma = require('../../config/prisma');
    const tenants = await prisma.tenant.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, companyName: true } }).catch(() => []);
    const names = new Map(tenants.map(t => [t.id, t.companyName || t.name]));
    for (const item of result.items) item.tenantName = names.get(item.tenantId) || null;
  }
  return result;
}

/** How many warnings and errors a company had in the last 24 hours and 7 days, by category */
async function summary(tenantId) {
  const since = new Date(Date.now() - 7 * DAY_MS);
  const dayAgo = new Date(Date.now() - DAY_MS);
  const rows = await TenantEvent.aggregate([
    { $match: { tenantId: String(tenantId), lastAt: { $gte: since }, level: { $in: ['warn', 'error'] } } },
    { $group: {
      _id: { category: '$category', level: '$level' },
      week: { $sum: '$count' },
      day: { $sum: { $cond: [{ $gte: ['$lastAt', dayAgo] }, '$count', 0] } },
      lastAt: { $max: '$lastAt' }
    } }
  ]);
  return rows.map(r => ({ category: r._id.category, level: r._id.level, last24h: r.day, last7d: r.week, lastAt: r.lastAt }));
}

module.exports = { record, list, listAll, summary, actorOf, LEVELS, CATEGORIES, retentionDays };
