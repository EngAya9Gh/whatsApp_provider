// Several numbers linked by QR per company (whatsapp/qr.numbers.js): the plan's limit (whoever links), managers
// and employees linking their own number, giving numbers out, the default number for sends without one, each
// number's analytics, and old single-number sessions moving to their number with no new scan. Prisma, Mongo
// and the sessions are in-memory stand-ins: nothing connects to WhatsApp.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { inject, fromRoot } = require('./helpers/env');
const { createFakePrisma } = require('./helpers/fakePrisma');

const SESSIONS = fs.mkdtempSync(path.join(os.tmpdir(), 'wakeel-qr-sessions-'));
process.env.WA_SESSIONS_DIR = SESSIONS;

const T = 'T1';
const db = {
  tenant: [{ id: T, plan: 'PRO', isActive: true, sessionStatus: 'DISCONNECTED', whatsappPhone: null }],
  planSetting: [{ id: 'p1', planCode: 'PRO', maxQrNumbers: 1 }],
  systemSetting: [{ id: 'GLOBAL', data: { addonQrNumberPrice: 30 } }],
  addonPurchase: [],
  subUser: [
    { id: 'm1', tenantId: T, name: 'Manager', role: 'MANAGER', channelId: null, isActive: true },
    { id: 'u2', tenantId: T, name: 'Sara', role: 'AGENT', channelId: null, isActive: true },
    { id: 'u3', tenantId: T, name: 'Ahmad', role: 'AGENT', channelId: 'meta1', isActive: true },
    { id: 'u4', tenantId: T, name: 'Omar', role: 'AGENT', channelId: null, isActive: true }
  ],
  whatsAppChannel: [
    { id: 'meta1', tenantId: T, providerType: 'META_CLOUD', name: 'Support', status: 'CONNECTED', createdAt: new Date(1) }
  ],
  messageLog: [],
  campaign: [],
  campaignTarget: []
};
inject('@prisma/client', { PrismaClient: createFakePrisma(db) });

let teams = [];
inject(fromRoot('src/models/mongo/Team'), {
  find: () => ({ select: () => ({ lean: async () => teams }) }),
  updateMany: async () => ({})
});

// The sessions: what was asked of them
const calls = [];
inject(fromRoot('src/modules/whatsapp/whatsapp.service'), {
  connect: async (tenantId, channelId, opts) => { calls.push(['connect', channelId, opts?.by ?? null]); return { channelId, status: 'CONNECTING' }; },
  disconnect: async (tenantId, channelId) => { calls.push(['disconnect', channelId]); return { channelId, status: 'DISCONNECTED' }; },
  getQr: async () => 'QR-TEXT',
  getGroups: async () => [],
  getStatus: async () => ({}),
  sendTextMessage: async (tenantId, phone, text, channelId) => { calls.push(['send', channelId]); }
});
inject(fromRoot('src/modules/billing/billing.service'), {
  checkLimit: async () => true,
  incrementUsage: async () => {},
  getUsage: async () => ({ messagesSent: 0, messagesFailed: 0, monthlyLimit: 1000, unlimited: false, remaining: 1000 })
});
inject(fromRoot('src/modules/meta/meta.service'), {});

const qrNumbers = require(fromRoot('src/modules/whatsapp/qr.numbers'));
const controller = require(fromRoot('src/modules/whatsapp/qr.numbers.controller'));
const legacy = require(fromRoot('src/modules/whatsapp/whatsapp.controller'));
const { ownQrNumber } = require(fromRoot('src/modules/channels/channel.access'));

const owner = () => ({ isSubUser: false, tenant: { id: T }, body: {}, params: {}, query: {} });
/** An employee as the auth middleware builds them: read again on every request */
const employee = (id, perms = {}) => ({
  isSubUser: true,
  tenant: { id: T },
  subUser: { ...db.subUser.find(u => u.id === id) },
  userPerms: perms,
  body: {},
  params: {},
  query: {}
});
const MANAGER = { can_manage_settings: true };
const LINK_OWN = { can_link_own_number: true };

async function call(method, req, ctrl = controller) {
  const out = { status: 200, body: null };
  const res = {
    status(code) { out.status = code; return res; },
    json(body) { out.body = body; return res; },
    setHeader() {}
  };
  await ctrl[method](req, res, (err) => { out.status = err?.status || 500; out.body = err; });
  return out;
}
const qrRow = (id) => db.whatsAppChannel.find(c => c.id === id);

test('the plan\'s limit counts every QR number not removed, whoever links it; an add-on raises it', async () => {
  const first = await call('add', { ...owner(), body: { name: 'Sales' } });
  assert.strictEqual(first.status, 201);
  const firstId = first.body.data.channelId;
  assert.deepStrictEqual([qrRow(firstId).providerType, qrRow(firstId).status, qrRow(firstId).name], ['BAILEYS', 'CONNECTING', 'Sales']);
  assert.deepStrictEqual(calls.at(-1), ['connect', firstId, null]);

  const refused = await call('add', employee('m1', MANAGER));
  assert.strictEqual(refused.status, 402);
  assert.strictEqual(refused.body.code, 'LIMIT_REACHED');

  db.addonPurchase.push({ id: 'a1', tenantId: T, kind: 'QR_NUMBERS', quantity: 1, status: 'ACTIVE' });
  const second = await call('add', { ...employee('m1', MANAGER), body: { name: 'Branch', members: ['u4'] } });
  assert.strictEqual(second.status, 201);
  const secondId = second.body.data.channelId;
  assert.strictEqual(qrNumbers.settingsOf(qrRow(secondId)).linkedBy, 'm1', 'who linked it is kept');
  assert.deepStrictEqual(calls.at(-1), ['connect', secondId, null], 'a manager sees the QR on the QR page: no personal room');
  assert.strictEqual(db.subUser.find(u => u.id === 'u4').channelId, secondId, 'the number is given out at once');

  const limits = (await call('list', owner())).body.data.limits;
  assert.deepStrictEqual([limits.used, limits.limit, limits.included, limits.extra], [2, 2, 1, 1]);

  // Removing a number frees its place, takes it from the people on it and keeps it for the reports
  const removed = await call('remove', { ...employee('m1', MANAGER), params: { channelId: secondId } });
  assert.strictEqual(removed.status, 200);
  assert.strictEqual(qrRow(secondId).status, 'REMOVED');
  assert.strictEqual(db.subUser.find(u => u.id === 'u4').channelId, null);
  assert.deepStrictEqual(calls.at(-1), ['disconnect', secondId]);
  assert.strictEqual(await qrNumbers.countUsed(T), 1);
  assert.deepStrictEqual((await call('list', owner())).body.data.numbers.map(n => n.id), [firstId]);
  assert.strictEqual((await call('connect', { ...owner(), params: { channelId: secondId } })).status, 404, 'a removed number cannot be scanned again');
});

test('an employee links their own number from their panel: it becomes their number, once', async () => {
  db.addonPurchase[0].quantity = 5;
  assert.strictEqual((await call('add', employee('u2'))).status, 403, 'without the permission');

  const added = await call('add', employee('u2', LINK_OWN));
  assert.strictEqual(added.status, 201);
  const ownId = added.body.data.channelId;
  assert.strictEqual(db.subUser.find(u => u.id === 'u2').channelId, ownId, 'their assigned number now');
  assert.strictEqual(qrRow(ownId).name, 'Sara', 'named after them');
  assert.deepStrictEqual(calls.at(-1), ['connect', ownId, 'u2'], 'the QR also goes to their own room');

  const again = await call('add', employee('u2', LINK_OWN));
  assert.deepStrictEqual([again.status, again.body.error.code], [409, 'OWN_NUMBER_EXISTS']);
  assert.strictEqual((await call('connect', { ...employee('u2', LINK_OWN), params: { channelId: ownId } })).status, 200, 'they scan it again');
  const qr = await call('qr', { ...employee('u2', LINK_OWN), params: { channelId: ownId } });
  assert.deepStrictEqual([qr.status, qr.body.data.qr, qr.body.data.status], [200, 'QR-TEXT', 'CONNECTING']);
  assert.strictEqual((await call('disconnect', { ...employee('u2', LINK_OWN), params: { channelId: ownId } })).status, 200);

  const other = qrNumbers.defaultNumber(T).then(n => n.id);
  assert.strictEqual((await call('connect', { ...employee('u2', LINK_OWN), params: { channelId: await other } })).status, 403, 'not someone else\'s number');
  assert.strictEqual((await call('qr', { ...employee('u4', LINK_OWN), params: { channelId: ownId } })).status, 403);

  const busy = await call('add', employee('u3', LINK_OWN));
  assert.deepStrictEqual([busy.status, busy.body.error.code], [409, 'OTHER_NUMBER_ASSIGNED'], 'they already work on a Meta number');

  // They see their own numbers only; the owner sees who linked it
  const mine = (await call('list', employee('u2', LINK_OWN))).body.data;
  assert.deepStrictEqual(mine.numbers.map(n => n.id), [ownId]);
  assert.deepStrictEqual([mine.me.canManage, mine.me.canLinkOwn, mine.me.ownNumberId, mine.limits], [false, true, ownId, null]);
  const all = (await call('list', owner())).body.data.numbers.find(n => n.id === ownId);
  assert.deepStrictEqual([all.linkedBy, all.members.map(m => m.id)], [{ id: 'u2', name: 'Sara' }, ['u2']]);
});

test('managers rename a number and choose who works on it', async () => {
  const id = (await qrNumbers.defaultNumber(T)).id;
  const updated = await call('update', { ...employee('m1', MANAGER), params: { channelId: id }, body: { name: 'Riyadh', members: ['u4', 'm1'] } });
  assert.strictEqual(updated.status, 200);
  assert.deepStrictEqual([updated.body.data.name, updated.body.data.members.map(m => m.id).sort()], ['Riyadh', ['m1', 'u4']]);

  await call('update', { ...owner(), params: { channelId: id }, body: { members: ['u4'] } });
  assert.deepStrictEqual(db.subUser.filter(u => u.channelId === id).map(u => u.id), ['u4'], 'the list replaces the people on it');
  assert.strictEqual((await call('update', { ...owner(), params: { channelId: id }, body: { members: ['nobody'] } })).status, 400);

  // A number a manager gave them is not theirs to scan again or unlink (that would log the company's phone out)
  const omar = () => employee('u4', LINK_OWN);
  assert.strictEqual((await call('connect', { ...omar(), params: { channelId: id } })).status, 403);
  assert.strictEqual((await call('disconnect', { ...omar(), params: { channelId: id } })).status, 403);
  assert.strictEqual((await call('qr', { ...omar(), params: { channelId: id } })).status, 403);
  const linkAnother = await call('add', omar());
  assert.deepStrictEqual([linkAnother.status, linkAnother.body.error.code], [409, 'OTHER_NUMBER_ASSIGNED']);
  const omarList = (await call('list', omar())).body.data.me;
  assert.deepStrictEqual([omarList.ownNumberId, omarList.hasOtherNumber], [null, true]);
});

test('the default number is the oldest connected one; a limited employee who leaves the number out sends from their own', async () => {
  const [a, b] = db.whatsAppChannel.filter(c => c.providerType === 'BAILEYS' && c.status !== 'REMOVED');
  a.status = 'DISCONNECTED';
  b.status = 'CONNECTED';
  assert.strictEqual((await qrNumbers.defaultNumber(T)).id, b.id, 'connected first');
  b.status = 'DISCONNECTED';
  assert.strictEqual((await qrNumbers.defaultNumber(T)).id, a.id, 'then the oldest');
  assert.strictEqual((await qrNumbers.defaultNumber(T, [b.id])).id, b.id, 'within the person\'s numbers');
  assert.strictEqual(await qrNumbers.defaultNumber(T, ['meta1']), null);

  const run = async (req) => {
    let status = null;
    let passed = false;
    await ownQrNumber(req, { status: (s) => { status = s; return { json: () => {} }; } }, () => { passed = true; });
    return passed ? 'next' : status;
  };
  teams = [];
  const sara = employee('u2', LINK_OWN);
  assert.strictEqual(await run(sara), 'next');
  assert.strictEqual(sara.body.channelId, db.subUser.find(u => u.id === 'u2').channelId, 'their own number is used');
  assert.strictEqual(await run(employee('u3')), 403, 'limited to a Meta number: they must name it');
  const named = { ...employee('u3'), body: { channelId: 'meta1' } };
  assert.strictEqual(await run(named), 'next');
  const own = owner();
  assert.strictEqual(await run(own), 'next');
  assert.strictEqual(own.body.channelId, undefined, 'the owner keeps the default number');
});

test('a send without a number goes from the default number, and its log keeps the number', async () => {
  const messageService = require(fromRoot('src/modules/message/message.service'));
  const def = await qrNumbers.defaultNumber(T);
  await messageService.sendCustomMessage(T, '966500000001', 'hello');
  assert.deepStrictEqual(calls.at(-1), ['send', def.id]);
  assert.strictEqual(db.messageLog.at(-1).channelId, def.id);

  const other = db.whatsAppChannel.find(c => c.providerType === 'BAILEYS' && c.status !== 'REMOVED' && c.id !== def.id);
  await messageService.sendCustomMessage(T, '966500000001', 'hello', other.id);
  assert.deepStrictEqual(calls.at(-1), ['send', other.id]);
  assert.strictEqual(db.messageLog.at(-1).channelId, other.id);
});

test('analytics: one number or every number the person may see; older sends count for the oldest number', async () => {
  const shift = require(fromRoot('src/modules/workforce/shift.service'));
  shift.getTimezone = async () => 'UTC';
  const analytics = require(fromRoot('src/modules/analytics/analytics.service'));
  const qr = db.whatsAppChannel.filter(c => c.providerType === 'BAILEYS');
  const [oldest, second, third] = qr.map(c => c.id);
  const now = new Date(Date.now() - 60000); // a minute ago: the report's period ends "now", excluded
  db.messageLog = [
    { id: 'm1', tenantId: T, channelId: oldest, status: 'SENT', messageType: 'CUSTOM', phone: '1', createdAt: now },
    { id: 'm2', tenantId: T, channelId: null, status: 'SENT', messageType: 'OTP', phone: '2', createdAt: now },
    { id: 'm3', tenantId: T, channelId: third, status: 'FAILED', messageType: 'CUSTOM', phone: '3', createdAt: now },
    { id: 'm4', tenantId: T, channelId: second, status: 'SENT', messageType: 'CUSTOM', phone: '4', createdAt: now }, // removed number
    { id: 'm5', tenantId: T, channelId: 'meta1', status: 'SENT', messageType: 'CUSTOM', phone: '5', createdAt: now }
  ];
  const total = async (opts) => (await analytics.getQrAnalytics(T, { days: 7, ...opts })).messages.total;
  assert.strictEqual(await total({}), 4, 'every QR number, the removed one and the older sends; not the Meta number');
  assert.strictEqual(await total({ channelId: oldest }), 2, 'the oldest number with the sends from before');
  assert.strictEqual(await total({ channelId: third }), 1);
  assert.strictEqual(await total({ allowedIds: [third, 'meta1'] }), 1, 'an employee sees their own numbers');
  await assert.rejects(analytics.getQrAnalytics(T, { days: 7, channelId: oldest, allowedIds: [third] }), (e) => e.status === 403);

  const one = await analytics.getQrAnalytics(T, { days: 7, channelId: third });
  assert.strictEqual(one.channelId, third);
  assert.ok(one.connection.channels.some(c => c.id === second), 'the removed number can still be picked for its history');
});

test('old single-number sessions become a number with no new scan; running again changes nothing', async () => {
  const L = 'T-legacy';
  db.tenant.push({ id: L, plan: 'PRO', isActive: true, sessionStatus: 'CONNECTED', whatsappPhone: '966511111111' });
  fs.mkdirSync(path.join(SESSIONS, L));
  fs.writeFileSync(path.join(SESSIONS, L, 'creds.json'), '{}');
  fs.mkdirSync(path.join(SESSIONS, 'not-a-tenant'));

  const manager = require(fromRoot('src/modules/whatsapp/session.manager'));
  assert.strictEqual(await manager.migrateLegacySessions(), 1);
  const moved = db.whatsAppChannel.find(c => c.tenantId === L);
  assert.deepStrictEqual([moved.providerType, moved.status, moved.phoneNumber], ['BAILEYS', 'CONNECTED', '966511111111']);
  assert.ok(fs.existsSync(path.join(SESSIONS, moved.id, 'creds.json')), 'the session folder is the number\'s now');
  assert.ok(!fs.existsSync(path.join(SESSIONS, L)));
  assert.ok(fs.existsSync(path.join(SESSIONS, 'not-a-tenant')), 'other folders are left alone');
  assert.strictEqual(await manager.migrateLegacySessions(), 0);
  assert.strictEqual(db.whatsAppChannel.filter(c => c.tenantId === L).length, 1);

  // Restoring: numbers with their folder start again; a scan left waiting, or a folder gone, is DISCONNECTED
  db.whatsAppChannel.push(
    { id: 'waiting', tenantId: L, providerType: 'BAILEYS', status: 'CONNECTING', createdAt: new Date() },
    { id: 'lost', tenantId: L, providerType: 'BAILEYS', status: 'CONNECTED', createdAt: new Date() }
  );
  const started = [];
  manager.createSession = async (id) => { started.push(id); };
  await manager.restoreAllSessions();
  assert.deepStrictEqual(started, [moved.id]);
  assert.deepStrictEqual([qrRow('waiting').status, qrRow('lost').status], ['DISCONNECTED', 'DISCONNECTED']);
  assert.deepStrictEqual([db.tenant.find(t => t.id === L).sessionStatus, db.tenant.find(t => t.id === L).whatsappPhone], ['CONNECTED', '966511111111']);

  // A phone already linked on another of the company's numbers is unlinked again, with the reason
  await manager.deleteSession('lost', { error: 'ALREADY_LINKED', phone: '966511111111' });
  assert.deepStrictEqual([qrRow('lost').status, qrNumbers.settingsOf(qrRow('lost')).error], ['DISCONNECTED', 'ALREADY_LINKED']);
});

test('the single-number routes from before work on the default number', async () => {
  const N = 'T-new';
  db.tenant.push({ id: N, plan: 'PRO', isActive: true, sessionStatus: 'DISCONNECTED', whatsappPhone: null });
  const req = { isSubUser: false, tenant: { id: N }, body: {}, params: {}, query: {} };
  const first = await call('connect', req, legacy);
  assert.strictEqual(first.status, 200);
  const created = db.whatsAppChannel.filter(c => c.tenantId === N);
  assert.strictEqual(created.length, 1, 'an account with no number gets its first');
  await call('connect', req, legacy);
  assert.strictEqual(db.whatsAppChannel.filter(c => c.tenantId === N).length, 1, 'then the same number again');
  assert.deepStrictEqual(calls.at(-1), ['connect', created[0].id, null]);
  fs.rmSync(SESSIONS, { recursive: true, force: true });
});
