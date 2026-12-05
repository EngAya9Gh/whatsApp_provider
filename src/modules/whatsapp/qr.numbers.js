// Numbers linked by QR (WhatsApp Web through Baileys). A company links as many as its plan allows
// (plan_settings.max_qr_numbers plus QR_NUMBERS add-ons, billing/addon.service), whoever links them. Each one is a
// whatsapp_channels row (providerType BAILEYS) whose id names its session (session.manager, sessions/<channel id>),
// and is given out like any number: an employee's assigned number or a team's (channels/channel.access).
//
// Who does what:
//  - The owner, API keys and employees with can_manage_settings link numbers, rename them, choose who works on
//    them, unlink and remove them.
//  - An employee with can_link_own_number links a number from their own panel: it becomes their assigned number,
//    and they can scan it again or unlink it (only a number they linked: never one a manager gave them). It shows
//    on the owner's QR page like any other.
//
// status: CONNECTING (waiting for the scan) | CONNECTED | DISCONNECTED | REMOVED (taken off the account: kept so
// its messages and campaigns keep their number in the reports, not counted in the limit, never shown to link)
// settings: { linkedBy: sub-user id or null (the owner), linkingBy: who asked for the latest QR, error }
//   error ALREADY_LINKED: the phone scanned is already linked on another of the company's numbers
//
// Sending without a number (older API integrations, OTP, message templates) goes from the default number: the
// oldest connected one. Tenant.sessionStatus / whatsappPhone summarize the numbers for the code that reads the
// account (login, admin, invoices): CONNECTED when any number is, the default number's phone.
const prisma = require('../../config/prisma');

const PROVIDER = 'BAILEYS';
const REMOVED = 'REMOVED';
const STATUSES = ['CONNECTING', 'CONNECTED', 'DISCONNECTED', REMOVED];
const FIELDS = { id: true, tenantId: true, providerType: true, name: true, phoneNumber: true, status: true, settings: true, createdAt: true };

const bad = (status, message, code) => ({ status, message, ...(code && { code }) });
const settingsOf = (row) => (row?.settings && typeof row.settings === 'object' && !Array.isArray(row.settings) ? row.settings : {});
const live = (tenantId) => ({ tenantId, providerType: PROVIDER, status: { not: REMOVED } });

/** The QR numbers that count against the plan's limit: every number not removed, connected or not */
function countUsed(tenantId) {
  return prisma.whatsAppChannel.count({ where: live(tenantId) });
}

/** One of the company's QR numbers (not removed), or 404 */
async function get(tenantId, channelId) {
  const row = channelId
    ? await prisma.whatsAppChannel.findFirst({ where: { ...live(tenantId), id: String(channelId) }, select: FIELDS })
    : null;
  if (!row) throw bad(404, 'QR number not found', 'QR_NUMBER_NOT_FOUND');
  return row;
}

/**
 * The number a send without one goes from: the oldest connected number (the oldest number when none is
 * connected), within allowedIds when the person is limited to some numbers. null when there is none.
 */
async function defaultNumber(tenantId, allowedIds = null) {
  if (allowedIds && !allowedIds.length) return null;
  const where = { ...live(tenantId), ...(allowedIds && { id: { in: allowedIds.map(String) } }) };
  const orderBy = { createdAt: 'asc' };
  return (await prisma.whatsAppChannel.findFirst({ where: { ...where, status: 'CONNECTED' }, select: FIELDS, orderBy }))
    || prisma.whatsAppChannel.findFirst({ where, select: FIELDS, orderBy });
}

/** Whether this request may link numbers and manage every QR number (the QR page) */
function canManage(req) {
  return !req.isSubUser || !!req.userPerms?.can_manage_settings;
}

/** Whether this employee may link a number from their own panel */
function canLinkOwn(req) {
  return !!req.isSubUser && !!req.userPerms?.can_link_own_number;
}

/**
 * The employee's own QR number: their assigned number when it is a QR number they linked themselves. A number a
 * manager gave them is not theirs to scan again or unlink: that would log the company's phone out.
 */
async function ownNumber(req) {
  if (!req.isSubUser || !req.subUser?.channelId) return null;
  const row = await prisma.whatsAppChannel.findFirst({ where: { ...live(req.tenant.id), id: req.subUser.channelId }, select: FIELDS });
  return row && settingsOf(row).linkedBy === req.subUser.id ? row : null;
}

/** May this request scan, unlink or watch this number: managers every number, an employee the number they linked */
async function assertCanLink(req, channelId) {
  const row = await get(req.tenant.id, channelId);
  if (canManage(req)) return row;
  if (canLinkOwn(req) && req.subUser.channelId === row.id && settingsOf(row).linkedBy === req.subUser.id) return row;
  throw bad(403, 'You do not have access to this number', 'CHANNEL_NOT_ALLOWED');
}

/**
 * The QR page's list: the numbers this person may see (allowedIds null = every number), with who linked each
 * one and who works on it (employees whose assigned number it is, teams that own it).
 */
async function list(tenantId, { allowedIds = null } = {}) {
  const rows = await prisma.whatsAppChannel.findMany({
    where: { ...live(tenantId), ...(allowedIds && { id: { in: allowedIds.map(String) } }) },
    select: FIELDS,
    orderBy: { createdAt: 'asc' }
  });
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const linkers = [...new Set(rows.map(r => settingsOf(r).linkedBy).filter(Boolean))];
  const [members, linkedBy, teams] = await Promise.all([
    prisma.subUser.findMany({ where: { tenantId, channelId: { in: ids } }, select: { id: true, name: true, channelId: true, isActive: true } }),
    linkers.length ? prisma.subUser.findMany({ where: { tenantId, id: { in: linkers } }, select: { id: true, name: true } }) : [],
    teamsOf(tenantId, ids)
  ]);
  return rows.map((r) => {
    const s = settingsOf(r);
    return {
      id: r.id,
      name: r.name || '',
      phoneNumber: r.phoneNumber || null,
      status: r.status,
      error: s.error || null,
      createdAt: r.createdAt,
      linkedBy: s.linkedBy ? (linkedBy.find(u => u.id === s.linkedBy) || { id: s.linkedBy, name: null }) : null,
      members: members.filter(m => m.channelId === r.id).map(m => ({ id: m.id, name: m.name, isActive: m.isActive })),
      teams: teams.filter(t => (t.channelIds || []).includes(r.id)).map(t => ({ id: String(t._id), name: t.name }))
    };
  });
}

async function teamsOf(tenantId, channelIds) {
  try {
    const Team = require('../../models/mongo/Team');
    return await Team.find({ tenantId, channelIds: { $in: channelIds } }).select('name channelIds').lean();
  } catch {
    return []; // Mongo down: the list still shows the numbers
  }
}

/** Puts these employees (and only these) on the number: their assigned number becomes it */
async function setMembers(tenantId, channelId, memberIds) {
  const ids = [...new Set((memberIds || []).map(String))];
  if (ids.length) {
    const found = await prisma.subUser.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true } });
    if (found.length !== ids.length) throw bad(400, 'Unknown team member');
  }
  await prisma.subUser.updateMany({ where: { tenantId, channelId, ...(ids.length && { id: { notIn: ids } }) }, data: { channelId: null } });
  if (ids.length) await prisma.subUser.updateMany({ where: { tenantId, id: { in: ids } }, data: { channelId } });
}

/**
 * A new number, waiting for its scan (the caller starts the session). Counts against the company's limit.
 * by: the sub-user who links it (null = the owner or an API key). An employee linking their own number gets it
 * as their assigned number; a manager may name the employees who work on it.
 */
async function create(tenantId, { name = '', by = null, members = [] } = {}) {
  const cleanName = String(name || '').trim().slice(0, 60);
  const { withLock } = require('../../utils/keyLock');
  // One at a time per company, so two clicks cannot both pass the limit
  return withLock(`qr-numbers:${tenantId}`, async () => {
    await require('../billing/addon.service').assertCanAdd(tenantId, 'QR_NUMBERS');
    const row = await prisma.whatsAppChannel.create({
      data: { tenantId, providerType: PROVIDER, name: cleanName, status: 'CONNECTING', settings: { linkedBy: by || null } },
      select: FIELDS
    });
    if (members.length) await setMembers(tenantId, row.id, members);
    return row;
  });
}

/** Renames a number and/or sets who works on it (managers) */
async function update(tenantId, channelId, { name, members } = {}) {
  const row = await get(tenantId, channelId);
  if (name !== undefined) {
    await prisma.whatsAppChannel.update({ where: { id: row.id }, data: { name: String(name || '').trim().slice(0, 60) } });
  }
  if (members !== undefined) {
    if (!Array.isArray(members)) throw bad(400, 'members must be a list of team member ids');
    await setMembers(tenantId, row.id, members);
  }
  return get(tenantId, row.id);
}

/** Merges into the number's settings (who links it, the last error) */
async function patchSettings(channelId, patch) {
  const row = await prisma.whatsAppChannel.findUnique({ where: { id: channelId }, select: { settings: true } });
  if (!row) return null;
  return prisma.whatsAppChannel.update({ where: { id: channelId }, data: { settings: { ...settingsOf(row), ...patch } } });
}

/**
 * Takes the number off the account (its phone was logged out by the caller): no one works on it any more,
 * it leaves the teams and stops counting against the limit.
 */
async function markRemoved(tenantId, channelId) {
  const row = await get(tenantId, channelId);
  await prisma.whatsAppChannel.update({ where: { id: row.id }, data: { status: REMOVED } });
  await prisma.subUser.updateMany({ where: { tenantId, channelId: row.id }, data: { channelId: null } });
  try {
    const Team = require('../../models/mongo/Team');
    await Team.updateMany({ tenantId, channelIds: row.id }, { $pull: { channelIds: row.id } });
  } catch { /* Mongo down: a removed number in a team gives no access (it cannot be found to send from) */ }
  await summarize(tenantId);
  return row;
}

/** Keeps the account's summary (Tenant.sessionStatus / whatsappPhone) in line with its numbers */
async function summarize(tenantId) {
  const rows = await prisma.whatsAppChannel.findMany({
    where: live(tenantId),
    select: { status: true, phoneNumber: true, createdAt: true },
    orderBy: { createdAt: 'asc' }
  });
  const connected = rows.find(r => r.status === 'CONNECTED');
  const sessionStatus = connected ? 'CONNECTED' : rows.some(r => r.status === 'CONNECTING') ? 'CONNECTING' : 'DISCONNECTED';
  await prisma.tenant.update({ where: { id: tenantId }, data: { sessionStatus, whatsappPhone: connected?.phoneNumber || null } }).catch(() => {});
  return { sessionStatus, whatsappPhone: connected?.phoneNumber || null };
}

/**
 * The QR numbers an analytics view covers: one number (when allowed), or every number the person may see.
 * Messages and campaigns from before numbers were kept apart have no number: they belong to the oldest number.
 * Returns { ids, includeUnnumbered } for the queries.
 */
async function analyticsScope(tenantId, { channelId = null, allowedIds = null } = {}) {
  const rows = await prisma.whatsAppChannel.findMany({
    where: { tenantId, providerType: PROVIDER },
    select: { id: true },
    orderBy: { createdAt: 'asc' }
  });
  const oldest = rows[0]?.id || null;
  let ids = rows.map(r => r.id);
  if (allowedIds) ids = ids.filter(id => allowedIds.includes(id));
  if (channelId) {
    if (!ids.includes(String(channelId))) throw bad(403, 'You do not have access to this number', 'CHANNEL_NOT_ALLOWED');
    ids = [String(channelId)];
  }
  return { ids, includeUnnumbered: !channelId && !allowedIds ? true : (oldest !== null && ids.includes(oldest)) };
}

module.exports = {
  PROVIDER,
  REMOVED,
  STATUSES,
  countUsed,
  get,
  defaultNumber,
  canManage,
  canLinkOwn,
  ownNumber,
  assertCanLink,
  list,
  create,
  update,
  setMembers,
  patchSettings,
  markRemoved,
  summarize,
  analyticsScope,
  settingsOf
};
