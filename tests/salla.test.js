// Salla (modules/stores/salla): the webhook signature, Salla's payloads in the store integration's shape (the
// order.created and order.status.updated shapes differ), each event routed to the integration, and the Merchant
// API: tokens renewed once under a lock and saved before use, a refused renewal asks for a reinstall, the store's
// statuses (standard ones by slug, custom ones by id), and a 401 renewing and trying once more.
// Salla and MongoDB are in-memory stand-ins. Secrets and tokens are made at run time.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { inject, fromRoot } = require('./helpers/env');
const { createFakeModel } = require('./helpers/fakeMongoModel');

if (!process.env.TOKEN_ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.SALLA_CLIENT_ID = `cid-${crypto.randomBytes(4).toString('hex')}`;
process.env.SALLA_CLIENT_SECRET = crypto.randomBytes(16).toString('hex');

const connections = createFakeModel([]);
inject(fromRoot('src/models/mongo/StoreConnection'), connections);

// Salla's servers
const calls = [];
let replies = [];
const fakeAxios = async (opts) => { calls.push({ method: opts.method, url: opts.url, data: opts.data, auth: opts.headers?.Authorization }); return next(opts); };
fakeAxios.post = async (url, data, opts) => { calls.push({ method: 'post', url, data, headers: opts?.headers }); return next({ url }); };
fakeAxios.get = async (url, opts) => { calls.push({ method: 'get', url, auth: opts?.headers?.Authorization }); return next({ url }); };
function next() {
  const r = replies.shift();
  if (!r) throw new Error('No reply prepared');
  if (r.status && r.status >= 400) throw Object.assign(new Error(`HTTP ${r.status}`), { response: { status: r.status, data: r.data || {} } });
  return { status: r.status || 200, data: r.data };
}
inject('axios', fakeAxios);

// The store integration, as the webhook calls it
const routed = [];
const stub = (name) => async (...args) => { routed.push([name, ...args]); return { ok: true }; };
inject(fromRoot('src/modules/stores/store.service'), {
  authorized: stub('authorized'), installed: stub('installed'), uninstalled: stub('uninstalled'), settingsSaved: stub('settingsSaved'),
  subscription: stub('subscription'), orderCreated: stub('orderCreated'), orderStatus: stub('orderStatus'), cartAbandoned: stub('cartAbandoned')
});

const webhook = require(fromRoot('src/modules/stores/salla/salla.webhook'));
const normalize = require(fromRoot('src/modules/stores/salla/salla.normalize'));
const api = require(fromRoot('src/modules/stores/salla/salla.api'));
const secretBox = require(fromRoot('src/utils/secretBox'));

beforeEach(() => {
  calls.length = 0;
  replies = [];
  routed.length = 0;
  connections.rows.splice(0);
});

// Salla's documented examples (shortened)
const ORDER_CREATED = {
  id: 2116149737, reference_id: 41027662, payment_method: 'cod',
  urls: { customer: 'https://salla.sa/store/order/abc', admin: 'https://s.salla.sa/orders/1' },
  status: { id: 566146469, name: 'بإنتظار المراجعة', slug: 'under_review', customized: { id: 986688842, name: 'بإنتظار المراجعة' } },
  amounts: { total: { amount: 196, currency: 'SAR' } },
  customer: { first_name: 'Mohammed', last_name: 'Ali', mobile: 501806978, mobile_code: '+966', email: 'm@example.com' },
  shipments: [{ tracking_number: null, tracking_link: null }]
};
const STATUS_UPDATED = {
  id: 1, status: 'تم الشحن', note: '', created_at: '2026-12-11 10:00:00',
  order: {
    id: 2116149737, reference_id: 41027662, status: { id: 1, name: 'تم الشحن', slug: 'shipped' }, payment_method: 'cod',
    amounts: { total: { amount: 196, currency: 'SAR' } }, customer: { id: 9, name: 'Mohammed Ali', mobile: '501806978', email: 'm@example.com' },
    shipping: { shipment: { id: 5, tracking_link: 'https://track.example.com/SMSA1' } }, urls: { customer: 'https://salla.sa/store/order/abc' }
  }
};

test('the signature: HMAC-SHA256 of the raw body with the webhook secret, in hex; anything else is refused', () => {
  const secret = crypto.randomBytes(24).toString('hex');
  const raw = Buffer.from(JSON.stringify({ event: 'order.created', merchant: 1 }));
  const good = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  assert.strictEqual(webhook.verifySignature(raw, good, secret), true);
  assert.strictEqual(webhook.verifySignature(raw, good.toUpperCase(), secret), true);
  assert.strictEqual(webhook.verifySignature(Buffer.from(raw.toString().replace('1', '2')), good, secret), false, 'body changed');
  assert.strictEqual(webhook.verifySignature(raw, good, crypto.randomBytes(24).toString('hex')), false, 'another secret');
  assert.strictEqual(webhook.verifySignature(raw, 'abc', secret), false);
  assert.strictEqual(webhook.verifySignature(raw, good, ''), false, 'no secret set: nothing accepted');
});

test('order.created → the common order: number, status, cash on delivery, the mobile with its country code, total, link', () => {
  assert.deepStrictEqual(normalize.order(ORDER_CREATED), {
    id: '2116149737', reference: '41027662', statusSlug: 'under_review', statusName: 'بإنتظار المراجعة', isCod: true,
    customer: { name: 'Mohammed Ali', firstName: 'Mohammed', phone: '966501806978', email: 'm@example.com' },
    total: { amount: 196, currency: 'SAR' }, tracking: { number: null, url: null }, url: 'https://salla.sa/store/order/abc'
  });
  assert.strictEqual(normalize.order({ ...ORDER_CREATED, payment_method: 'mada' }).isCod, false);
});

test('order.status.updated (the order inside, a full name, the mobile without its code) and abandoned carts in both amount shapes', () => {
  const o = normalize.order(STATUS_UPDATED.order);
  assert.deepStrictEqual([o.statusSlug, o.customer.firstName, o.customer.phone, o.tracking.url], ['shipped', 'Mohammed', '966501806978', 'https://track.example.com/SMSA1']);

  const cart = normalize.cart({ id: 1097962121, total: 100, checkout_url: 'https://salla.sa/store/checkout/1', age_in_minutes: 83, customer: { name: 'سارة أحمد', mobile: '+966500000001' } });
  assert.deepStrictEqual([cart.id, cart.customer.firstName, cart.customer.phone, cart.total, cart.url], ['1097962121', 'سارة', '966500000001', { amount: 100, currency: 'SAR' }, 'https://salla.sa/store/checkout/1']);
  assert.ok(Math.abs(Date.now() - 83 * 60e3 - cart.abandonedAt.getTime()) < 5000);
  assert.deepStrictEqual(normalize.cart({ id: 2, total: { amount: 50.5, currency: 'SAR' }, customer: {} }).total, { amount: 50.5, currency: 'SAR' });
  assert.strictEqual(normalize.phoneOf({ mobile: '0500000001' }), '966500000001');
});

test('each event reaches the integration: keys (expiry a unix time), link code, subscription, orders, carts; others ignored', async () => {
  const access = crypto.randomBytes(12).toString('hex');
  await webhook.handle({ event: 'app.store.authorize', merchant: 1234, data: { access_token: access, refresh_token: 'r', expires: 1900000000, scope: 'orders.read_write' } });
  assert.deepStrictEqual(routed[0].slice(0, 3), ['authorized', 'salla', 1234]);
  assert.deepStrictEqual(routed[0][3], { accessToken: access, refreshToken: 'r', expiresAt: new Date(1900000000 * 1000), scope: 'orders.read_write' });

  await webhook.handle({ event: 'app.settings.updated', merchant: 1234, data: { settings: { link_code: 'WK-AB12-CD34' } } });
  assert.deepStrictEqual(routed[1], ['settingsSaved', 'salla', 1234, { linkCode: 'WK-AB12-CD34' }]);

  await webhook.handle({ event: 'app.subscription.started', merchant: 1234, data: { plan_name: 'النمو', plan_type: 'recurring', end_date: '2027-01-11' } });
  assert.deepStrictEqual(routed[2][3], { plan: 'النمو', state: 'subscription.started', endsAt: '2027-01-11' });

  await webhook.handle({ event: 'order.created', merchant: 1234, data: ORDER_CREATED });
  assert.deepStrictEqual([routed[3][0], routed[3][3].id, routed[3][3].isCod], ['orderCreated', '2116149737', true]);
  await webhook.handle({ event: 'order.status.updated', merchant: 1234, data: STATUS_UPDATED });
  assert.deepStrictEqual([routed[4][0], routed[4][3].statusSlug, routed[4][3].reference], ['orderStatus', 'shipped', '41027662']);
  await webhook.handle({ event: 'abandoned.cart', merchant: 1234, data: { id: 5, total: 10, customer: { name: 'x', mobile: '+966500000001' } } });
  assert.strictEqual(routed[5][0], 'cartAbandoned');
  await webhook.handle({ event: 'app.uninstalled', merchant: 1234, data: {} });
  assert.strictEqual(routed[6][0], 'uninstalled');

  assert.deepStrictEqual(await webhook.handle({ event: 'product.created', merchant: 1234, data: {} }), { ignored: 'product.created' });
  assert.deepStrictEqual(await webhook.handle({ event: 'order.created', data: {} }), { ignored: 'no merchant' });
  assert.strictEqual(routed.length, 7);
});

/** A connected store whose token ends in `ms` */
async function store(ms) {
  return connections.create({
    platform: 'salla', merchantId: '1234', status: 'ACTIVE',
    tokens: { access: secretBox.seal('old-access'), refresh: secretBox.seal('old-refresh'), expiresAt: new Date(Date.now() + ms) }
  });
}

test('tokens: used as they are until their last day; then renewed once (form, client keys) and the new pair saved before use', async () => {
  const c = await store(5 * 864e5);
  assert.strictEqual(await api.accessToken(c), 'old-access');
  assert.strictEqual(calls.length, 0);

  connections.rows[0].tokens.expiresAt = new Date(Date.now() + 3600e3);
  replies.push({ data: { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 1209599, token_type: 'bearer' } });
  assert.strictEqual(await api.accessToken(c), 'new-access');
  const body = new URLSearchParams(calls[0].data);
  assert.strictEqual(calls[0].url, 'https://accounts.salla.sa/oauth2/token');
  assert.strictEqual(calls[0].headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.deepStrictEqual([body.get('grant_type'), body.get('refresh_token'), body.get('client_id'), body.get('client_secret')], ['refresh_token', 'old-refresh', process.env.SALLA_CLIENT_ID, process.env.SALLA_CLIENT_SECRET]);
  const row = connections.rows[0];
  assert.deepStrictEqual([secretBox.open(row.tokens.access), secretBox.open(row.tokens.refresh)], ['new-access', 'new-refresh']);
  assert.ok(row.tokens.expiresAt > Date.now() + 13 * 864e5);

  // Two calls at once: one renewal
  row.tokens.expiresAt = new Date(Date.now() + 60e3);
  calls.length = 0;
  replies.push({ data: { access_token: 'third', refresh_token: 'r3', expires_in: 1209599 } });
  const both = await Promise.all([api.accessToken(c), api.accessToken(c)]);
  assert.deepStrictEqual(both, ['third', 'third']);
  assert.strictEqual(calls.length, 1);
});

test('a refused renewal marks the store to reinstall the app', async () => {
  const c = await store(60e3);
  replies.push({ status: 400, data: { error: 'invalid_grant' } });
  await assert.rejects(api.accessToken(c), e => e.code === 'REAUTH');
  assert.strictEqual(connections.rows[0].status, 'REAUTH');
});

test('statuses (standard by slug, custom by id) and moving an order: slug or status_id; a 401 renews and tries once more', async () => {
  const c = await store(5 * 864e5);
  replies.push({ data: { data: [
    { id: 11, name: 'قيد التنفيذ', type: 'original', slug: 'in_progress', is_active: true },
    { id: 12, name: 'مؤكد هاتفياً', type: 'custom', slug: 'in_progress', parent: { id: 11, name: 'قيد التنفيذ' }, is_active: true },
    { id: 13, name: 'قديمة', type: 'custom', slug: 'canceled', is_active: false }
  ] } });
  assert.deepStrictEqual(await api.listStatuses(c), [
    { value: 'in_progress', label: 'قيد التنفيذ', slug: 'in_progress' },
    { value: '12', label: 'قيد التنفيذ ← مؤكد هاتفياً', slug: 'in_progress' }
  ]);

  replies.push({ status: 201, data: { success: true } });
  await api.updateOrderStatus(c, '2116149737', 'in_progress');
  replies.push({ status: 201, data: { success: true } });
  await api.updateOrderStatus(c, '2116149737', '12');
  assert.deepStrictEqual(calls.slice(1).map(x => [x.method, x.url, x.data]), [
    ['post', 'https://api.salla.dev/admin/v2/orders/2116149737/status', { slug: 'in_progress' }],
    ['post', 'https://api.salla.dev/admin/v2/orders/2116149737/status', { status_id: 12 }]
  ]);

  calls.length = 0;
  replies.push({ status: 401 }, { data: { access_token: 'fresh', refresh_token: 'r2', expires_in: 1209599 } }, { status: 201, data: {} });
  await api.updateOrderStatus(c, '1', 'canceled');
  assert.deepStrictEqual(calls.map(x => x.url), ['https://api.salla.dev/admin/v2/orders/1/status', 'https://accounts.salla.sa/oauth2/token', 'https://api.salla.dev/admin/v2/orders/1/status']);
  assert.strictEqual(calls[2].auth, 'Bearer fresh');
});
