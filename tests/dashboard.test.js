// The home page (dashboard.overview): conversations, replies, payments, wallet and the channels, counted from
// what happened in the period (and the one before, to compare), and only what each person may see.
// Needs MongoDB (TEST_MONGO_URL). Prisma is an in-memory stand-in.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { inject, fromRoot, mongoUrl, skipUnless } = require('./helpers/env');
const { createFakePrisma } = require('./helpers/fakePrisma');

const skip = skipUnless('TEST_MONGO_URL');

const T = 'T';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const ago = (days, plusMinutes = 0) => new Date(NOW - days * DAY + plusMinutes * 60000);

const db = {
  tenant: [{
    id: T, plan: 'PRO', walletBalance: 120.5, currency: 'SAR', sessionStatus: 'DISCONNECTED', whatsappPhone: null,
    customFeatures: { META_API: true, BAILEYS_SEND_MESSAGE: true, LIVE_CHAT: true }
  }],
  planSetting: [],
  whatsAppChannel: [
    { id: 'qr1', tenantId: T, providerType: 'BAILEYS', name: '', status: 'CONNECTED', createdAt: new Date(1) },
    { id: 'ch1', tenantId: T, providerType: 'META_CLOUD', name: 'Sales', status: 'CONNECTED', createdAt: new Date(2) },
    { id: 'ig1', tenantId: T, providerType: 'INSTAGRAM', name: 'shop.sa', status: 'CONNECTED', createdAt: new Date(3) },
    { id: 'tt1', tenantId: T, providerType: 'TIKTOK', name: 'shop_tt', status: 'DISCONNECTED', createdAt: new Date(4) },
    { id: 'web1', tenantId: T, providerType: 'WEBCHAT', name: 'Website', status: 'CONNECTED', settings: { enabled: false }, createdAt: new Date(5) },
    { id: 'other', tenantId: 'OTHER', providerType: 'META_CLOUD', name: 'Not ours', status: 'CONNECTED', createdAt: new Date(6) }
  ],
  messageLog: [
    { id: 'l1', tenantId: T, channelId: 'ch1', status: 'SENT', createdAt: ago(1) },
    { id: 'l2', tenantId: T, channelId: null, status: 'FAILED', createdAt: ago(2) }, // a QR send that failed still went out
    { id: 'l3', tenantId: T, channelId: 'ch1', status: 'QUEUED', createdAt: ago(1) }, // not sent yet
    { id: 'l4', tenantId: T, channelId: 'ch1', status: 'SENT', createdAt: ago(20) } // before the period
  ],
  walletTransaction: [
    { id: 'w1', tenantId: T, type: 'CAMPAIGN_CHARGE', amount: -40, createdAt: ago(2) },
    { id: 'w2', tenantId: T, type: 'REFUND', amount: 5, createdAt: ago(2) },
    { id: 'w3', tenantId: T, type: 'TOP_UP', amount: 100, createdAt: ago(2) },
    { id: 'w4', tenantId: T, type: 'CHANNEL_FEE', amount: -10, createdAt: ago(9) }
  ]
};
// The stand-in has no aggregate(): the wallet's sums
const FakePrisma = createFakePrisma(db);
class PrismaWithAggregate extends FakePrisma {
  constructor() {
    super();
    this.walletTransaction.aggregate = async ({ where }) => {
      const rows = db.walletTransaction.filter(r => r.tenantId === where.tenantId && where.type.in.includes(r.type)
        && r.createdAt >= where.createdAt.gte && r.createdAt < where.createdAt.lt);
      return { _sum: { amount: rows.length ? rows.reduce((s, r) => s + r.amount, 0) : null } };
    };
  }
}
inject('@prisma/client', { PrismaClient: PrismaWithAggregate });

const mongoose = require(fromRoot('node_modules/mongoose'));
const ChatThread = require(fromRoot('src/models/mongo/ChatThread'));
const ChatMessage = require(fromRoot('src/models/mongo/ChatMessage'));
const PaymentGateway = require(fromRoot('src/models/mongo/PaymentGateway'));
const PaymentLink = require(fromRoot('src/models/mongo/PaymentLink'));
const { overview } = require(fromRoot('src/modules/dashboard/dashboard.overview'));

const owner = { isOwner: true };

before(async () => {
  if (skip) return;
  await mongoose.connect(mongoUrl('dashboard'));
  await mongoose.connection.db.dropDatabase();

  const id = () => new mongoose.Types.ObjectId();
  const [t1, t2, t3, t4] = [id(), id(), id(), id()];
  // Inserted as they are, to set the past creation dates
  await ChatThread.collection.insertMany([
    { _id: t1, tenantId: T, channelId: 'ch1', contactPhone: '966500000001', createdAt: ago(2), lastMessageAt: ago(2, 10) },
    { _id: t2, tenantId: T, channelId: 'ig1', contactPhone: 'ig:1', createdAt: ago(1), lastMessageAt: ago(1) },
    { _id: t3, tenantId: T, channelId: 'web1', contactPhone: 'web:1', createdAt: ago(10), lastMessageAt: ago(3, 1) },
    { _id: t4, tenantId: T, channelId: 'tt1', contactPhone: 'tt:1', createdAt: ago(40), lastMessageAt: ago(30) }
  ]);
  const msg = (threadId, direction, at, extra = {}) => ({ _id: id(), threadId, direction, type: 'TEXT', content: 'x', createdAt: at, ...extra });
  await ChatMessage.collection.insertMany([
    // WhatsApp: the customer wrote, a person answered 10 minutes later
    msg(t1, 'INBOUND', ago(2)),
    msg(t1, 'OUTBOUND', ago(2, 10), { senderId: 'A' }),
    // Instagram: nobody answered yet
    msg(t2, 'INBOUND', ago(1)),
    // Website: a conversation of the previous period answered after 30 minutes…
    msg(t3, 'INBOUND', ago(10)),
    msg(t3, 'OUTBOUND', ago(10, 30), { senderId: 'B' }),
    // …and this period only an automatic reply: the customer still waits for a person
    msg(t3, 'INBOUND', ago(3)),
    msg(t3, 'OUTBOUND', ago(3, 1), { isAutomated: true }),
    // A team note and a rating are neither a reply nor a customer message
    msg(t3, 'OUTBOUND', ago(3, 2), { isInternal: true }),
    msg(t1, 'INBOUND', ago(2, 20), { content: '[العميل قام بتقييم الخدمة: 5]' }),
    // TikTok: long ago
    msg(t4, 'INBOUND', ago(30))
  ]);

  await PaymentGateway.collection.insertOne({ tenantId: T, provider: 'moyasar', live: true, currency: 'SAR' });
  const link = (extra) => ({ _id: id(), tenantId: T, threadId: t1, provider: 'moyasar', amount: 0, currency: 'SAR', description: 'x', live: true, expiresAt: ago(-2), ...extra });
  await PaymentLink.collection.insertMany([
    link({ status: 'paid', amount: 249, paidAt: ago(1) }),
    link({ status: 'paid', amount: 100, paidAt: ago(9) }), // previous period
    link({ status: 'paid', amount: 500, paidAt: ago(1), live: false }), // a test payment: not money
    link({ status: 'paid', amount: 30, currency: 'USD', paidAt: ago(1) }), // from before a currency change
    link({ status: 'pending' }), // can still be paid
    link({ status: 'pending', expiresAt: ago(1) }), // ran out: not open
    link({ status: 'paid', amount: 999, paidAt: ago(1), tenantId: 'OTHER' })
  ]);
});

after(async () => {
  if (skip) return;
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('conversations: new ones by channel, customer messages, waiting for a person, reply time, against the previous period', { skip }, async () => {
  const { period, conversations: c } = await overview(T, { days: 7, member: owner });
  assert.strictEqual(period.days, 7);
  assert.strictEqual(c.hasLiveChat, true);
  assert.strictEqual(c.new, 2);
  assert.deepStrictEqual(c.byChannel.map(b => [b.type, b.count]).sort(), [['instagram', 1], ['whatsapp', 1]]);
  assert.strictEqual(c.newChange, 100, 'one new conversation in the previous period');
  assert.strictEqual(c.customerMessages, 3, 'the rating is not a customer message');
  assert.strictEqual(c.customerMessagesChange, 200);
  assert.strictEqual(c.awaitingReply, 2, 'Instagram unanswered, and the website only got an automatic reply');
  assert.strictEqual(c.avgReplyMinutes, 10);
  assert.strictEqual(c.avgReplyChange, -66.7, 'faster than the 30 minutes before');

  // The chart: one row per day; sent = replies in the conversations and messages sent from the API (not queued ones)
  assert.strictEqual(c.daily.length >= 7, true);
  assert.strictEqual(c.daily.reduce((s, d) => s + d.inbound, 0), 3);
  assert.strictEqual(c.daily.reduce((s, d) => s + d.outbound, 0), 4);
  // The daily sending average: the chart's sent over the 7 days
  assert.deepStrictEqual([c.perDay.days, c.perDay.avgSent], [7, 0.6]);
});

test('payments: what was paid in the gateway\'s mode and currency, the open links; the wallet: spending less refunds', { skip }, async () => {
  const { payments: p, wallet: w } = await overview(T, { days: 7, member: owner });
  assert.deepStrictEqual(
    [p.connected, p.live, p.currency, p.collected, p.paidCount, p.collectedChange, p.openLinks],
    [true, true, 'SAR', 249, 1, 149, 1]
  );
  assert.deepStrictEqual(p.otherCurrencies, [{ currency: 'USD', total: 30, count: 1 }]);
  assert.deepStrictEqual([w.balance, w.currency, w.spent, w.spentChange], [120.5, 'SAR', 35, 250]);
});

test('channels: each one with whether it works now and where to reconnect it; each QR number is one of them', { skip }, async () => {
  const { channels, pages } = await overview(T, { member: owner });
  assert.deepStrictEqual(channels.map(ch => [ch.type, ch.name, ch.connected, ch.path]), [
    ['whatsapp_qr', null, true, '/connect'], // its own state, not the account's summary
    ['whatsapp', 'Sales', true, '/connect-meta'],
    ['instagram', 'shop.sa', true, '/connect-social'],
    ['tiktok', 'shop_tt', false, '/connect-social'],
    ['webchat', 'Website', false, '/webchat'] // the widget is switched off
  ]);
  assert.deepStrictEqual(pages, { liveChat: true, connect: true, metaAnalytics: true, qrAnalytics: true, ticketAnalytics: true, payments: true, billing: true });
});

test('a team member sees only what their permissions and numbers allow', { skip }, async () => {
  // No analytics, settings or billing permission: the channels only
  const plain = await overview(T, { member: { isOwner: false, perms: { can_view_live_chat: true }, channelIds: null } });
  assert.deepStrictEqual([plain.conversations, plain.payments, plain.wallet], [null, null, null]);
  assert.strictEqual(plain.channels.length, 5);
  assert.deepStrictEqual(plain.pages, { liveChat: true, connect: false, metaAnalytics: false, qrAnalytics: false, ticketAnalytics: false, payments: false, billing: false });

  // Analytics on the Instagram account only
  const ig = await overview(T, { member: { isOwner: false, perms: { can_view_analytics: true }, channelIds: ['ig1'] } });
  assert.deepStrictEqual(ig.channels.map(ch => ch.type), ['instagram'], 'no QR number: it is not one of theirs');
  assert.deepStrictEqual([ig.conversations.new, ig.conversations.customerMessages, ig.conversations.awaitingReply], [1, 1, 1]);
  assert.strictEqual(ig.conversations.daily.reduce((s, d) => s + d.outbound, 0), 0, 'API sends on other numbers are not theirs');
});

test('no QR number yet: whoever may use every number is shown where to link one', { skip }, async () => {
  const saved = db.whatsAppChannel;
  db.whatsAppChannel = saved.filter(c => c.providerType !== 'BAILEYS');
  try {
    const { channels } = await overview(T, { member: owner });
    assert.deepStrictEqual(channels.map(ch => [ch.id, ch.type, ch.connected]).slice(0, 2), [[null, 'whatsapp_qr', false], ['ch1', 'whatsapp', true]]);
    const limited = await overview(T, { member: { isOwner: false, perms: {}, channelIds: ['ch1'] } });
    assert.deepStrictEqual(limited.channels.map(ch => ch.type), ['whatsapp'], 'not for someone limited to other numbers');
  } finally {
    db.whatsAppChannel = saved;
  }
});

test('an unknown period falls back to 7 days', { skip }, async () => {
  assert.strictEqual((await overview(T, { days: 5, member: owner })).period.days, 7);
  assert.strictEqual((await overview(T, { days: '30', member: owner })).period.days, 30);
});

test('picked days: one row per local day of the account, the average over those days, a bad range refused', { skip }, async () => {
  const { localDate, addDays } = require(fromRoot('src/utils/zonedDay'));
  const today = localDate('Asia/Riyadh'); // no timezone saved: the default
  const week = await overview(T, { from: addDays(today, -6), to: today, member: owner });
  assert.deepStrictEqual([week.period.days, week.period.from, week.period.to], [7, addDays(today, -6), today]);
  assert.deepStrictEqual(week.conversations.daily.map(d => d.date), Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)));
  const sent = week.conversations.daily.reduce((s, d) => s + d.outbound, 0);
  assert.strictEqual(week.conversations.perDay.avgSent, Math.round((sent / 7) * 10) / 10);

  const longAgo = await overview(T, { from: addDays(today, -200), to: addDays(today, -100), member: owner });
  assert.deepStrictEqual([longAgo.conversations.new, longAgo.conversations.perDay.avgSent, longAgo.conversations.perDay.peak], [0, 0, null]);
  assert.strictEqual(longAgo.payments.openLinks, 1, 'links open now, whatever the period');

  await assert.rejects(overview(T, { from: addDays(today, 1), to: addDays(today, 1), member: owner }), (e) => e.status === 400);
});
