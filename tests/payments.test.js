// Payment links from Live Chat: a business connects its own Moyasar / Tap account with its secret key, a
// team member sends a link from a conversation, and the link is marked paid only when the gateway itself
// says so (asked again by id with the business's key) — in full and in the link's currency. Then the chat
// shows it, a team note is added and the customer gets a receipt once. Databases, Meta and the gateways
// are test doubles.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');
const { inject, fromRoot } = require('./helpers/env');

// ── A small in-memory collection: equality, $in, $ne, $gte, $lt, null and $or filters; $set updates ──
const get = (doc, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
const same = (a, b) => (a instanceof Date || b instanceof Date ? +new Date(a) === +new Date(b) : String(a) === String(b));
function matches(doc, filter = {}) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some(f => matches(doc, f));
    const value = get(doc, key);
    if (cond === null) return value == null;
    if (cond && typeof cond === 'object' && !(cond instanceof Date) && !(cond instanceof mongoose.Types.ObjectId)) {
      return Object.entries(cond).every(([op, arg]) => {
        if (op === '$in') return arg.some(a => same(a, value));
        if (op === '$ne') return !same(arg, value);
        if (op === '$gte') return value != null && +new Date(value) >= +new Date(arg);
        if (op === '$gt') return value != null && +new Date(value) > +new Date(arg);
        if (op === '$lt') return value != null && +new Date(value) < +new Date(arg);
        if (op === '$type') return typeof value === arg;
        throw new Error(`operator ${op} not in the test double`);
      });
    }
    return value !== undefined && same(cond, value);
  });
}
const setPath = (obj, path, value) => {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] = o[k] || {};
  o[keys.at(-1)] = value;
};
// A copy that keeps ObjectIds and dates as they are (structuredClone would turn them into plain objects)
const clone = (v) => {
  if (v instanceof mongoose.Types.ObjectId || v instanceof Date || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(clone);
  return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x !== 'function').map(([k, x]) => [k, clone(x)]));
};
const query = (value) => {
  const p = Promise.resolve(value);
  p.select = () => p; p.lean = () => p; p.sort = () => p; p.skip = () => p; p.limit = () => p;
  return p;
};
function collection(defaults = {}) {
  const rows = [];
  const copy = (d) => (d ? clone(d) : null);
  const apply = (doc, update) => { for (const [k, v] of Object.entries(update.$set || {})) setPath(doc, k, v); };
  const api = {
    rows,
    create: async (data) => {
      const doc = { _id: new mongoose.Types.ObjectId(), ...defaults, ...data, createdAt: new Date(), updatedAt: new Date() };
      rows.push(doc);
      const live = { ...clone(doc), save: async () => { Object.assign(doc, clone(live)); } };
      return live;
    },
    findOne: (f) => query(copy(rows.find(r => matches(r, f)))),
    findById: (id) => query(copy(rows.find(r => same(r._id, id)))),
    find: (f) => query(rows.filter(r => matches(r, f)).map(copy)),
    countDocuments: async (f) => rows.filter(r => matches(r, f)).length,
    aggregate: async () => [],
    updateOne: async (f, update) => {
      const doc = rows.find(r => matches(r, f));
      if (!doc) return { modifiedCount: 0 };
      apply(doc, update);
      return { modifiedCount: 1 };
    },
    findOneAndUpdate: (f, update, opts = {}) => {
      let doc = rows.find(r => matches(r, f));
      if (!doc && opts.upsert) { doc = { _id: new mongoose.Types.ObjectId(), ...defaults, ...f }; rows.push(doc); }
      if (doc) apply(doc, update);
      return query(copy(doc));
    },
    deleteOne: async (f) => { const i = rows.findIndex(r => matches(r, f)); if (i >= 0) rows.splice(i, 1); }
  };
  return api;
}

const gateways = collection({ autoReceipt: true });
const links = collection({ status: 'creating', paidAt: null, checkedAt: null, receiptSentAt: null, messageId: null });
const messages = collection();
let threads = [];
const sends = [];
const events = [];
let failSend = false;

inject(fromRoot('src/models/mongo/PaymentGateway'), gateways);
inject(fromRoot('src/models/mongo/PaymentLink'), links);
inject(fromRoot('src/models/mongo/ChatMessage'), {
  ...messages,
  create: async (data) => {
    const doc = await messages.create(data);
    return { ...doc, toObject: () => clone(doc) };
  },
  exists: async () => false
});
inject(fromRoot('src/models/mongo/ChatThread'), {
  findOne: (f) => query(threads.find(t => matches(t, f)) || null),
  findById: (id) => query(threads.find(t => same(t._id, id)) || null),
  find: (f) => query(threads.filter(t => matches(t, f))),
  updateOne: async () => {}
});
inject(fromRoot('src/models/mongo/ChatSettings'), { findOne: () => query({ timezone: 'Asia/Riyadh' }) });
inject(fromRoot('src/models/mongo/CampaignDelivery'), { find: () => query([]), updateMany: async () => {} });

const CHANNELS = { wa: { id: 'wa', tenantId: 'T', providerType: 'META_CLOUD', displayPhoneNumber: '+966 55 012 3456' } };
inject('@prisma/client', {
  PrismaClient: class {
    constructor() {
      this.whatsAppChannel = { findUnique: async ({ where }) => CHANNELS[where.id] || null };
      this.contact = { findFirst: async () => null };
    }
  }
});
const record = (name) => async (...args) => {
  if (failSend) throw new Error('Meta refused');
  sends.push({ name, args });
  return { messages: [{ id: `wamid.${sends.length}` }] };
};
inject(fromRoot('src/modules/meta/meta.service'), {
  sendText: record('text'), sendMedia: record('media'), sendButtons: record('buttons'), sendList: record('list'), sendLinkButton: record('link')
});
inject(fromRoot('src/modules/billing/billing.service'), { checkLimit: async () => true, incrementUsage: async () => {} });
inject(fromRoot('src/modules/webhook/webhook.service'), { syncCrmContact: async () => null });
inject(fromRoot('src/modules/tickets/tickets.service'), { getActiveTicket: async () => null });
inject(fromRoot('src/services/socket.service'), { emitToTenant: (tenantId, name, data) => events.push({ name, data }) });
inject(fromRoot('src/config/redis'), { redisClient: { status: 'end' } });
// The public webhooks (payment.paid / expired / canceled for the business's own system): what was published
const published = [];
const noEvent = async () => null;
inject(fromRoot('src/modules/webhooks/webhook.events'), {
  paymentChanged: async (tenantId, link) => { published.push({ tenantId, status: link.status, reference: link.reference, id: String(link._id) }); },
  messageReceived: noEvent, messageSent: noEvent, conversationAssigned: noEvent, conversationUnassigned: noEvent, conversationClosed: noEvent, conversationReopened: noEvent
});

// ── The gateways: what they were asked, and what they answer ──
const calls = [];
let invoices = {}; // id → the gateway's invoice
let rejectKey = false;
const reply = (data) => ({ data });
const refuse = (status, data) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });
const http = {
  async request({ method, url, data, auth, headers }) {
    calls.push({ method, url, data, auth, headers });
    if (rejectKey) throw refuse(401, { type: 'authentication_error', message: 'Invalid authorization credentials' });
    const path = url.replace(/^https:\/\/api\.(moyasar\.com\/v1|tap\.company\/v2)/, '');
    if (method === 'get' && path.startsWith('/invoices?')) return reply([]);
    if (method === 'post' && path === '/invoices/list') return reply({ invoices: [] });
    if (method === 'post' && path === '/invoices') {
      const id = url.includes('tap') ? `inv_${calls.length}` : `0b6d-${calls.length}`;
      invoices[id] = url.includes('tap')
        ? { id, status: 'CREATED', url: `https://invoices.tap.company/invoice/${id}`, amount: data.order.amount, currency: data.order.currency }
        : { id, status: 'initiated', url: `https://checkout.moyasar.com/invoices/${id}`, amount: data.amount, currency: data.currency, payments: [] };
      return reply(invoices[id]);
    }
    const id = decodeURIComponent(path.split('/')[2] || '');
    if (!invoices[id]) throw refuse(404, { type: 'record_not_found', message: 'Not found' });
    if (method === 'get') return reply(invoices[id]);
    if (method === 'put' || method === 'delete') { invoices[id].status = url.includes('tap') ? 'CANCELLED' : 'canceled'; return reply(invoices[id]); }
    throw new Error(`unexpected ${method} ${url}`);
  }
};

const chatService = require(fromRoot('src/modules/chat/chat.service'));
const secretBox = require(fromRoot('src/utils/secretBox'));
const { PaymentService } = require(fromRoot('src/modules/payments/payment.service'));
const payments = new PaymentService({ http });

// Made-up keys, put together at run time so no line of this file looks like a real key to secret scanners
const fakeKey = (...parts) => parts.join('_');
const MOYASAR_KEY = fakeKey('sk', 'live', 'Abc123Def456Ghi789');
const TAP_KEY = fakeKey('sk', 'test', 'WakeelTapExampleKey0001');

beforeEach(() => {
  for (const c of [gateways, links, messages]) c.rows.length = 0;
  threads = [{ _id: new mongoose.Types.ObjectId(), tenantId: 'T', channelId: 'wa', contactName: 'محمد', contactPhone: '966500000001', lastInboundAt: new Date() }];
  sends.length = 0; events.length = 0; calls.length = 0; published.length = 0;
  invoices = {};
  rejectKey = false;
  failSend = false;
  process.env.APP_URL = 'https://provider.example.com';
});

const threadId = () => String(threads[0]._id);
const connectMoyasar = () => payments.connect('T', { provider: 'moyasar', secretKey: MOYASAR_KEY, currency: 'SAR' }, 'owner');
const lastLink = () => links.rows.at(-1);
const pay = (id, extra = {}) => Object.assign(invoices[id], { status: 'paid', ...extra });

test('connecting: only a working secret key is kept, encrypted, and never shown again', async () => {
  await assert.rejects(payments.connect('T', { provider: 'moyasar', secretKey: fakeKey('pk', 'live', 'Abc123Def456') }), e => e.code === 'PAYMENT_KEY_PUBLISHABLE');
  await assert.rejects(payments.connect('T', { provider: 'moyasar', secretKey: 'hello' }), e => e.code === 'PAYMENT_KEY_INVALID');
  await assert.rejects(payments.connect('T', { provider: 'paypal', secretKey: MOYASAR_KEY }), /Moyasar or Tap/);
  rejectKey = true;
  await assert.rejects(connectMoyasar(), e => e.code === 'PAYMENT_KEY_INVALID', 'the gateway refused it');
  assert.strictEqual(gateways.rows.length, 0);
  rejectKey = false;

  const view = await connectMoyasar();
  assert.deepStrictEqual(calls.at(-1).auth, { username: MOYASAR_KEY, password: '' }, 'Moyasar: Basic auth with the secret key');
  assert.strictEqual(view.connected, true);
  assert.strictEqual(view.live, true);
  assert.strictEqual(view.keyHint, 'sk_live_••••i789');
  assert.ok(!JSON.stringify(view).includes(MOYASAR_KEY), 'the key never goes back to the dashboard');
  assert.notStrictEqual(gateways.rows[0].secretKey, MOYASAR_KEY);
  assert.strictEqual(secretBox.open(gateways.rows[0].secretKey), MOYASAR_KEY);

  const changed = await payments.connect('T', { autoReceipt: false, currency: 'AED' });
  assert.strictEqual(changed.autoReceipt, false);
  assert.strictEqual(changed.currency, 'AED');
  assert.strictEqual(secretBox.open(gateways.rows[0].secretKey), MOYASAR_KEY, 'settings change without the key keeps it');
});

test('a Moyasar link: invoice in halalas, sent as a "Pay now" button with the link\'s own amount', async () => {
  await assert.rejects(payments.createLink('T', threadId(), { amount: 250, description: 'Abaya' }), e => e.code === 'PAYMENTS_NOT_CONNECTED');
  await connectMoyasar();
  await assert.rejects(payments.createLink('T', threadId(), { amount: 0, description: 'Abaya' }), /amount/);
  await assert.rejects(payments.createLink('T', threadId(), { amount: 10.555, description: 'Abaya' }), /2 digits/);
  await assert.rejects(payments.createLink('T', threadId(), { amount: 250, description: '  ' }), /what the payment is for/);
  await assert.rejects(payments.createLink('T', threadId(), { amount: 0.5, description: 'Tip' }), e => e.code === 'PAYMENT_AMOUNT_TOO_SMALL');
  assert.strictEqual(links.rows.length, 0, 'a refused invoice leaves no link behind');

  const { link, message } = await payments.createLink('T', threadId(), { amount: 250, description: 'عباية سوداء مقاس 54', expiresInHours: 72 }, { key: 'u1', senderId: 'u1', name: 'Sara' });
  const created = calls.find(c => c.method === 'post' && c.url.endsWith('/invoices')).data;
  assert.strictEqual(created.amount, 25000);
  assert.strictEqual(created.currency, 'SAR');
  assert.strictEqual(created.metadata.wakeel_link, link.id);
  assert.strictEqual(created.callback_url, `https://provider.example.com/api/v1/payments/notify/${link.id}`);
  assert.strictEqual(created.success_url, `https://provider.example.com/api/v1/payments/return/${link.id}`);
  assert.ok(Math.abs(new Date(created.expired_at) - Date.now() - 72 * 3600e3) < 5000);

  const sent = sends.at(-1);
  assert.strictEqual(sent.name, 'link');
  assert.strictEqual(sent.args[3], 'ادفع الآن');
  assert.match(sent.args[4], /^https:\/\/checkout\.moyasar\.com\//);
  assert.match(sent.args[2], /250\.00 ر\.س/);
  assert.match(sent.args[2], /عباية سوداء مقاس 54/);
  assert.strictEqual(message.payment.status, 'pending');
  assert.strictEqual(message.payment.amount, 250);
  assert.strictEqual(message.senderId, 'u1', 'a person sent it');
  assert.strictEqual(lastLink().status, 'pending');
  assert.strictEqual(String(lastLink().messageId), String(message._id));
  assert.strictEqual(lastLink().createdByName, 'Sara');
});

test('no public https address: the link is still made, the scheduler finds out instead', async () => {
  process.env.APP_URL = 'http://localhost:3000';
  await connectMoyasar();
  await payments.createLink('T', threadId(), { amount: 99, description: 'Cake' });
  const created = calls.find(c => c.method === 'post' && c.url.endsWith('/invoices')).data;
  assert.strictEqual(created.callback_url, undefined);
  assert.strictEqual(created.success_url, undefined);
});

test('paid: the gateway is asked again, the chat updates, one team note and one receipt', async () => {
  await connectMoyasar();
  const { link } = await payments.createLink('T', threadId(), { amount: 250, description: 'Abaya', lang: 'en' });
  const id = lastLink().providerId;

  await payments.notify(link.id); // a notification before paying changes nothing
  assert.strictEqual(lastLink().status, 'pending');

  pay(id, { payments: [{ status: 'paid', updated_at: '2026-11-28T10:00:00Z' }] });
  lastLink().checkedAt = null;
  await payments.notify(link.id);
  assert.strictEqual(lastLink().status, 'paid');
  assert.strictEqual(new Date(lastLink().paidAt).toISOString(), '2026-11-28T10:00:00.000Z');
  const card = messages.rows.find(m => m.payment);
  assert.strictEqual(card.payment.status, 'paid', 'the message in the chat shows it');
  assert.ok(events.some(e => e.name === 'payment_updated' && e.data.status === 'paid' && e.data.linkId === link.id));
  const notes = messages.rows.filter(m => m.isInternal && m.source === 'PAYMENT');
  assert.strictEqual(notes.length, 1);
  assert.match(notes[0].content, /The customer paid SAR 250\.00/);
  const receipt = sends.filter(s => s.name === 'text');
  assert.strictEqual(receipt.length, 1);
  assert.match(receipt[0].args[2], /We received your payment of SAR 250\.00 \(Abaya\)/);

  // The gateway's notification and the customer's return page arrive too: nothing twice
  lastLink().checkedAt = null;
  await payments.notify(link.id);
  await payments.webhook('moyasar', { type: 'payment_paid', data: { id: 'pay_1', invoice_id: id } });
  assert.strictEqual(messages.rows.filter(m => m.source === 'PAYMENT').length, 1);
  assert.strictEqual(sends.filter(s => s.name === 'text').length, 1);
});

test('the business\'s own system hears of a payment once, with its order number, only after the gateway confirmed it', async () => {
  await connectMoyasar();
  await assert.rejects(payments.createLink('T', threadId(), { amount: 10, description: 'x', reference: 'R'.repeat(101) }), /order number/);
  const { link } = await payments.createLink('T', threadId(), { amount: 249, description: 'Abaya', reference: '  10452 ' });
  assert.strictEqual(link.reference, '10452');
  const id = lastLink().providerId;

  // A notification while the gateway still says unpaid publishes nothing
  await payments.notify(link.id);
  assert.deepStrictEqual(published, []);

  // A payment of another amount is not a payment
  pay(id, { amount: 100 });
  lastLink().checkedAt = null;
  await payments.notify(link.id);
  assert.deepStrictEqual(published, []);

  pay(id, { amount: 24900 });
  lastLink().checkedAt = null;
  await payments.notify(link.id);
  await payments.webhook('moyasar', { id });
  await payments.refresh('T', link.id);
  assert.deepStrictEqual(published, [{ tenantId: 'T', status: 'paid', reference: '10452', id: link.id }]);

  // Canceled and expired links are told too; a link without an order number has reference null
  const second = (await payments.createLink('T', threadId(), { amount: 50, description: 'Deposit' })).link;
  await payments.cancel('T', second.id, threadId());
  assert.deepStrictEqual(published.at(-1), { tenantId: 'T', status: 'canceled', reference: null, id: second.id });
  assert.strictEqual(published.length, 2);
});

test('a payment of another amount or currency is not marked paid; the receipt respects the setting and the 24 hours', async () => {
  await connectMoyasar();
  const { link } = await payments.createLink('T', threadId(), { amount: 250, description: 'Abaya' });
  pay(lastLink().providerId, { amount: 100 });
  await payments.refresh('T', link.id);
  assert.strictEqual(lastLink().status, 'pending');

  invoices[lastLink().providerId].amount = 25000;
  invoices[lastLink().providerId].currency = 'USD';
  await payments.refresh('T', link.id);
  assert.strictEqual(lastLink().status, 'pending');

  // Customer last wrote 2 days ago: the payment is recorded, no receipt message
  threads[0].lastInboundAt = new Date(Date.now() - 48 * 3600e3);
  invoices[lastLink().providerId].currency = 'SAR';
  await payments.refresh('T', link.id);
  assert.strictEqual(lastLink().status, 'paid');
  assert.strictEqual(sends.filter(s => s.name === 'text').length, 0);

  // autoReceipt off
  threads[0].lastInboundAt = new Date();
  await payments.connect('T', { autoReceipt: false });
  const second = await payments.createLink('T', threadId(), { amount: 10, description: 'Box' });
  pay(lastLink().providerId, { amount: 1000 });
  await payments.refresh('T', second.link.id);
  assert.strictEqual(lastLink().status, 'paid');
  assert.strictEqual(sends.filter(s => s.name === 'text').length, 0);
  await assert.rejects(payments.refresh('T2', second.link.id), e => e.status === 404, 'another business cannot see it');
});

test('a Tap link: decimal amount, milliseconds, no SMS of its own; KWD keeps 3 decimals', async () => {
  await payments.connect('T', { provider: 'tap', secretKey: TAP_KEY, currency: 'KWD' });
  assert.strictEqual(calls.at(-1).headers.Authorization, `Bearer ${TAP_KEY}`);
  const { link } = await payments.createLink('T', threadId(), { amount: 12.5, description: 'Perfume', expiresInHours: 24, lang: 'en' });
  const body = calls.find(c => c.method === 'post' && c.url.endsWith('/v2/invoices')).data;
  assert.strictEqual(body.order.amount, 12.5);
  assert.strictEqual(body.order.currency, 'KWD');
  assert.strictEqual(body.mode, 'PAY');
  assert.ok(Math.abs(body.expiry - Date.now() - 24 * 3600e3) < 5000);
  assert.deepStrictEqual(body.customer.phone, { country_code: '966', number: '500000001' });
  assert.strictEqual(body.notifications.dispatch, false);
  assert.strictEqual(body.post.url, `https://provider.example.com/api/v1/payments/notify/${link.id}`);
  assert.match(sends.at(-1).args[2], /Amount: KWD 12\.500/);

  invoices[lastLink().providerId].status = 'PAID';
  await payments.webhook('tap', { id: lastLink().providerId, status: 'PAID' });
  assert.strictEqual(lastLink().status, 'paid');
});

test('when the message cannot be sent, the link is withdrawn at the gateway', async () => {
  await connectMoyasar();
  failSend = true;
  await assert.rejects(payments.createLink('T', threadId(), { amount: 250, description: 'Abaya' }), /Meta refused/);
  assert.strictEqual(lastLink().status, 'canceled');
  await new Promise(r => setImmediate(r));
  assert.ok(calls.some(c => c.method === 'put' && c.url.endsWith('/cancel')));
});

test('canceling an unpaid link; a paid one cannot be canceled', async () => {
  await connectMoyasar();
  const { link } = await payments.createLink('T', threadId(), { amount: 50, description: 'Deposit' });
  const after = await payments.cancel('T', link.id, threadId());
  assert.strictEqual(after.status, 'canceled');
  assert.ok(events.some(e => e.name === 'payment_updated' && e.data.status === 'canceled'));
  await assert.rejects(payments.cancel('T', link.id), /unpaid/);
});

test('the scheduler asks young links often, old ones rarely, and closes links long past expiry', async () => {
  await connectMoyasar();
  await payments.createLink('T', threadId(), { amount: 20, description: 'A' });
  const young = lastLink();
  young.checkedAt = new Date(Date.now() - 60 * 1000); // asked a minute ago
  await payments.createLink('T', threadId(), { amount: 30, description: 'B' });
  const due = lastLink();
  due.checkedAt = new Date(Date.now() - 3 * 60 * 1000);
  pay(due.providerId, { amount: 3000 });
  await payments.createLink('T', threadId(), { amount: 40, description: 'C', expiresInHours: 1 });
  const stale = lastLink();
  stale.createdAt = new Date(Date.now() - 3 * 24 * 3600e3);
  stale.expiresAt = new Date(Date.now() - 2 * 24 * 3600e3);
  stale.checkedAt = new Date(Date.now() - 3 * 3600e3);

  const run = await payments.sweep();
  assert.strictEqual(run.checked, 2, 'the link asked a minute ago waits');
  assert.strictEqual(due.status, 'paid');
  assert.strictEqual(stale.status, 'expired');
  assert.strictEqual(young.status, 'pending');
});
