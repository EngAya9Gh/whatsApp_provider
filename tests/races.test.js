// Things that happen at the same moment: two tickets routed together go to two agents (not both to the
// one whose turn it was), and delivery statuses handled out of order never move a message backwards
// (a late "delivered" after "read"). Prisma and the team are in-memory doubles; the status check also
// runs on a real MongoDB when TEST_MONGO_URL is set.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const { inject, fromRoot, mongoUrl, skipUnless } = require('./helpers/env');

const tick = () => new Promise(resolve => setImmediate(resolve));

// ─── Routing ───
let tickets = [];
let team = null;
const fakePrisma = {
  subUser: { findMany: async ({ where }) => { await tick(); return where.id.in.map(id => ({ id })); } },
  ticket: {
    findFirst: async () => { await tick(); return null; },
    groupBy: async ({ where }) => {
      await tick();
      const open = tickets.filter(t => t.status === 'OPEN' && where.assignedToId.in.includes(t.assignedToId));
      const by = {};
      open.forEach(t => { by[t.assignedToId] = (by[t.assignedToId] || 0) + 1; });
      return Object.entries(by).map(([assignedToId, n]) => ({ assignedToId, _count: { _all: n } }));
    },
    // A conditional UPDATE is atomic in MySQL; here one JS turn does the same
    updateMany: async ({ where, data }) => {
      await tick();
      const hit = tickets.filter(t => t.id === where.id && (t.assignedToId ?? null) === where.assignedToId);
      hit.forEach(t => Object.assign(t, data));
      return { count: hit.length };
    }
  }
};
inject(fromRoot('src/config/prisma.js'), fakePrisma);
inject(fromRoot('src/models/mongo/Team'), {
  findOne: () => ({ lean: async () => { await tick(); return JSON.parse(JSON.stringify(team)); } }),
  updateOne: async (_, { $set }) => { await tick(); Object.assign(team, $set); }
});
inject(fromRoot('src/modules/workforce/shift.service'), { getOnShiftUserIds: async () => [] });
inject(fromRoot('src/modules/tickets/tickets.service'), { stampAssigned: async () => {} });

const routingService = require(fromRoot('src/modules/workforce/routing.service'));

beforeEach(() => {
  tickets = [
    { id: 't1', threadId: 'th1', channelId: 'ch', status: 'OPEN', assignedToId: null },
    { id: 't2', threadId: 'th2', channelId: 'ch', status: 'OPEN', assignedToId: null }
  ];
});

for (const mode of ['ROUND_ROBIN', 'LEAST_BUSY']) {
  test(`${mode}: two tickets routed at the same moment go to two different agents`, async () => {
    team = { _id: 'team1', name: 'Support', memberIds: ['A', 'B', 'C'], lastAssignedUserId: null, routing: { mode, onlyOnShift: false, stickyOwner: false } };
    const chosen = await Promise.all(tickets.map(t => routingService.autoAssignTicket('T', { ...t })));
    assert.deepStrictEqual(chosen.sort(), ['A', 'B']);
    assert.deepStrictEqual(tickets.map(t => t.assignedToId).sort(), ['A', 'B']);
    assert.ok(['A', 'B'].includes(team.lastAssignedUserId));
  });
}

// ─── Delivery statuses ───
const { messageLogWhere, chatMessageFilter, earlierThan } = require(fromRoot('src/utils/deliveryStatus'));

/** What the database would do with messageLogWhere(): MySQL rows in memory */
function applyLog(row, wamid, status) {
  const where = messageLogWhere(wamid, status);
  const ok = row.metaMessageId === where.metaMessageId &&
    (!where.OR || where.OR.some(c => (c.deliveryStatus === null ? row.deliveryStatus === null : c.deliveryStatus.in.includes(row.deliveryStatus))));
  if (ok) row.deliveryStatus = status;
}

test('message logs: a status only moves forward, whatever order the webhooks are handled in', () => {
  const orders = [
    ['sent', 'delivered', 'read'],
    ['read', 'delivered', 'sent'],
    ['delivered', 'read', 'sent'],
    ['sent', 'read', 'delivered']
  ];
  for (const order of orders) {
    const row = { metaMessageId: 'w1', deliveryStatus: 'sent' };
    order.forEach(s => applyLog(row, 'w1', s));
    assert.strictEqual(row.deliveryStatus, 'read', order.join(' → '));
  }
  const failed = { metaMessageId: 'w1', deliveryStatus: 'sent' };
  ['failed', 'delivered'].forEach(s => applyLog(failed, 'w1', s));
  assert.strictEqual(failed.deliveryStatus, 'failed', 'a failed message is not delivered later');
  const pending = { metaMessageId: 'w1', deliveryStatus: null };
  applyLog(pending, 'w1', 'delivered');
  assert.strictEqual(pending.deliveryStatus, 'delivered');
  assert.strictEqual(earlierThan('something-new'), null, 'an unknown status is not checked');
  assert.deepStrictEqual(messageLogWhere('w1', 'something-new'), { metaMessageId: 'w1' });
});

const MONGO = mongoUrl('races');
let mongoose = null;
after(async () => {
  if (!mongoose) return;
  await mongoose.connection.db.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test('chat messages on MongoDB: a late "delivered" or "sent" never undoes "read"', { skip: skipUnless('TEST_MONGO_URL'), timeout: 30000 }, async () => {
  mongoose = require(fromRoot('node_modules/mongoose'));
  await mongoose.connect(MONGO);
  await mongoose.connection.db.dropDatabase();
  const ChatMessage = require(fromRoot('src/models/mongo/ChatMessage'));
  const threadId = new mongoose.Types.ObjectId();
  await ChatMessage.create([
    { threadId, direction: 'OUTBOUND', type: 'TEXT', content: 'a', status: 'SENT', metaMessageId: 'wa' },
    { threadId, direction: 'OUTBOUND', type: 'TEXT', content: 'b', status: 'SENT', metaMessageId: 'wb' },
    { threadId, direction: 'OUTBOUND', type: 'TEXT', content: 'c', metaMessageId: 'wc' }
  ]);
  const apply = (wamid, status) => ChatMessage.updateMany(chatMessageFilter(wamid, status), { $set: { status: status.toUpperCase() } });

  for (const s of ['read', 'delivered', 'sent']) await apply('wa', s);
  for (const s of ['sent', 'delivered']) await apply('wb', s);
  await apply('wc', 'delivered'); // a message saved without a status

  const status = async (wamid) => (await ChatMessage.findOne({ metaMessageId: wamid }).lean()).status;
  assert.strictEqual(await status('wa'), 'READ');
  assert.strictEqual(await status('wb'), 'DELIVERED');
  assert.strictEqual(await status('wc'), 'DELIVERED');
});
