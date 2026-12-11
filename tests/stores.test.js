// Connected online stores (modules/stores): the merchant's settings and their checks, linking a store with a
// one-time code, the order messages (sent once however often the platform reports an event), the cash-on-
// delivery question and its answer (a Meta button, or "1"/"2" on a QR number) moving the order on the platform,
// cart reminders planned once and stopped by an order, review requests after delivery, and an app removed.
// MongoDB and the platform are in-memory stand-ins; sending is recorded, not sent. Keys are made at run time.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { inject, fromRoot } = require('./helpers/env');
const { createFakeModel } = require('./helpers/fakeMongoModel');

if (!process.env.TOKEN_ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const connections = createFakeModel([]);
const orders = createFakeModel([]);
const jobs = createFakeModel([]);
const codes = createFakeModel([]);
inject(fromRoot('src/models/mongo/StoreConnection'), connections);
inject(fromRoot('src/models/mongo/StoreOrder'), orders);
inject(fromRoot('src/models/mongo/StoreJob'), jobs);
inject(fromRoot('src/models/mongo/StoreLinkCode'), codes);

const channels = [
  { id: 'meta1', tenantId: 'T', providerType: 'META_CLOUD' },
  { id: 'qr1', tenantId: 'T', providerType: 'BAILEYS' },
  { id: 'web1', tenantId: 'T', providerType: 'WEBCHAT' }
];
inject('@prisma/client', {
  PrismaClient: class {
    constructor() {
      this.whatsAppChannel = { findFirst: async ({ where }) => channels.find(c => c.id === where.id && c.tenantId === where.tenantId) || null };
    }
  }
});

// What went out, and what Meta says about templates
const sent = [];
inject(fromRoot('src/modules/message/message.service'), {
  sendCustomMessage: async (tenantId, phone, text, channelId) => { sent.push({ via: 'text', tenantId, phone, text, channelId }); return { success: true }; },
  sendMetaTemplate: async (tenantId, phone, name, lang, components, channelId, opts) => { sent.push({ via: 'template', tenantId, phone, name, components, channelId, text: opts.previewText }); return { success: true }; }
});
let templateStatus = 'APPROVED';
const createdTemplates = [];
inject(fromRoot('src/modules/meta/meta.template.service'), {
  createTemplate: async (channel, t) => { createdTemplates.push(t); return { id: `tpl_${createdTemplates.length}`, status: templateStatus }; },
  listTemplates: async () => ({ data: [] }),
  getTemplateById: async () => ({ status: templateStatus })
});
// The platform: what it was asked
const platformCalls = [];
inject(fromRoot('src/modules/stores/salla/salla.api'), {
  updateOrderStatus: async (c, orderId, status) => { platformCalls.push({ orderId, status }); },
  listStatuses: async () => [{ value: 'in_progress', label: 'قيد التنفيذ' }],
  storeInfo: async () => null
});
inject(fromRoot('src/services/socket.service'), { emitToTenant() {} });

const stores = require(fromRoot('src/modules/stores/store.service'));
const { normalizeStoreSettings, fill, toTemplate, DEFAULTS } = require(fromRoot('src/modules/stores/store.settings'));
const secretBox = require(fromRoot('src/utils/secretBox'));

const M = '7001';
const order = (extra = {}) => ({
  id: '9001', reference: '1042', statusSlug: 'under_review', isCod: false,
  customer: { name: 'سارة أحمد', firstName: 'سارة', phone: '966500000001' },
  total: { amount: 249, currency: 'SAR' }, tracking: { number: null, url: null }, url: 'https://shop.example.com/o/1042',
  ...extra
});

/** A linked store with these settings (on top of the defaults) */
async function linkedStore(settings = {}) {
  const fakeAccess = crypto.randomBytes(16).toString('hex');
  await stores.authorized('salla', M, { accessToken: fakeAccess, refreshToken: crypto.randomBytes(16).toString('hex'), expiresAt: new Date(Date.now() + 864e5) }, { name: 'متجر العطور' });
  const { code } = await stores.createLinkCode('T', 'salla');
  assert.deepStrictEqual(await stores.settingsSaved('salla', M, { linkCode: code.toLowerCase() }), { linked: true, tenantId: 'T' });
  const c = await connections.findOne({ merchantId: M });
  const { settings: s, errors } = normalizeStoreSettings({ channelId: 'meta1', ...settings }, DEFAULTS);
  assert.deepStrictEqual(errors, []);
  c.settings = s;
  await c.save();
  return c;
}

beforeEach(() => {
  for (const m of [connections, orders, jobs, codes]) m.rows.splice(0);
  sent.length = 0;
  createdTemplates.length = 0;
  platformCalls.length = 0;
  templateStatus = 'APPROVED';
});

test('settings: defaults pass; unknown slots, empty texts, out-of-order reminders and marketing without consent are refused', () => {
  assert.deepStrictEqual(normalizeStoreSettings({}).errors, []);
  const bad = normalizeStoreSettings({
    orderCreated: { enabled: true, text: 'طلبك {orderr}' },
    statuses: { shipped: { enabled: true, text: '' } },
    carts: { enabled: true, steps: [{ afterMinutes: 120, text: 'a {link}' }, { afterMinutes: 60, text: 'b {coupon}' }] },
    review: { enabled: true, text: 'x' }
  });
  assert.ok(bad.errors.some(e => e.includes('unknown slot {orderr}')));
  assert.ok(bad.errors.some(e => e.includes('Status shipped: write the message')));
  assert.ok(bad.errors.some(e => e.includes('Cart reminder 2: must come after reminder 1')));
  assert.ok(bad.errors.some(e => e.includes('write the discount code')));
  assert.ok(bad.errors.some(e => e.includes('agreed to receive WhatsApp messages')));
  assert.strictEqual(normalizeStoreSettings({ carts: { steps: [{ afterMinutes: 1 }] } }).settings.carts.steps[0].afterMinutes, 30, 'at least 30 minutes');
});

test('texts: slots filled (a missing one left out), and as a Meta template ({{1}}…, never starting or ending with a variable)', () => {
  assert.strictEqual(fill('أهلاً {name} طلبك {order} رقم التتبع {tracking}', { name: 'سارة', order: '1042' }), 'أهلاً سارة طلبك 1042 رقم التتبع');
  assert.deepStrictEqual(toTemplate('{name} طلبك {order} و{name} {link}'), { body: '- {{1}} طلبك {{2}} و{{1}} {{3}} .', slots: ['name', 'order', 'link'], example: ['سارة', '1042', 'https://store.example.com/order/1042'] });
});

test('linking: the store\'s keys are kept encrypted; a wrong or used code links nothing; the dashboard never sees the keys', async () => {
  const fakeAccess = crypto.randomBytes(16).toString('hex');
  await stores.authorized('salla', M, { accessToken: fakeAccess, refreshToken: 'r', expiresAt: null });
  const c = connections.rows[0];
  assert.notStrictEqual(c.tokens.access, fakeAccess);
  assert.strictEqual(secretBox.open(c.tokens.access), fakeAccess);
  assert.strictEqual(c.tenantId ?? null, null, 'no Wakeel account yet');

  assert.deepStrictEqual(await stores.settingsSaved('salla', M, { linkCode: 'WK-AAAA-BBBB' }), { linked: false });
  const { code } = await stores.createLinkCode('T', 'salla');
  assert.match(code, /^WK-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.strictEqual((await stores.settingsSaved('salla', M, { linkCode: code })).linked, true);
  assert.strictEqual((await stores.settingsSaved('salla', M, { linkCode: code })).linked, false, 'a code works once');

  const [listed] = await stores.list('T');
  assert.strictEqual(JSON.stringify(listed).includes(c.tokens.access), false);
  assert.strictEqual(listed.tokens, undefined);
  assert.deepStrictEqual(await stores.list('OTHER'), []);
});

test('a new order: one message from the chosen number, once, however often the platform reports it', async () => {
  await linkedStore();
  await stores.orderCreated('salla', M, order());
  await stores.orderCreated('salla', M, order());
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual([sent[0].via, sent[0].phone, sent[0].channelId], ['template', '966500000001', 'meta1']);
  assert.strictEqual(sent[0].text, 'أهلاً سارة 👋 استلمنا طلبك رقم 1042 بقيمة 249 ر.س، وبنبدأ تجهيزه الآن.');
  assert.deepStrictEqual(sent[0].components[0].parameters.map(p => p.text), ['سارة', '1042', '249 ر.س']);
  assert.strictEqual(createdTemplates[0].category, 'UTILITY');

  // A status the merchant switched on: once; one they did not: nothing
  await stores.orderStatus('salla', M, order({ statusSlug: 'shipped', tracking: { number: 'SA1', url: 'https://track.example.com/SA1' } }));
  await stores.orderStatus('salla', M, order({ statusSlug: 'delivering', tracking: { number: 'SA1', url: 'https://track.example.com/SA1' } }));
  await stores.orderStatus('salla', M, order({ statusSlug: 'in_progress' }));
  assert.strictEqual(sent.length, 2);
  assert.match(sent[1].text, /رقم التتبع: SA1 ، وتقدر تتابعه من هنا: https:\/\/track\.example\.com\/SA1/);
});

test('a template Meta has not approved yet: nothing sent, the reason kept, and the next event tries again', async () => {
  await linkedStore();
  templateStatus = 'PENDING';
  const first = await stores.orderCreated('salla', M, order());
  assert.deepStrictEqual([first.sent, first.reason], [false, 'TEMPLATE_PENDING']);
  assert.strictEqual(sent.length, 0);
  const [{ activity }] = await stores.list('T');
  assert.strictEqual(activity[0].reason, 'TEMPLATE_PENDING');
  templateStatus = 'APPROVED';
  connections.rows[0].templates.orderCreated.checkedAt = new Date(0);
  assert.strictEqual((await stores.orderCreated('salla', M, order())).sent, true, 'not marked as sent before');
});

test('cash on delivery (Meta number): the question with two buttons instead of "order received"; "confirm" moves the order and thanks the customer', async () => {
  const c = await linkedStore();
  await stores.orderCreated('salla', M, order({ isCod: true }));
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].name, /^wakeel_cod_/);
  const buttons = sent[0].components.filter(x => x.type === 'button');
  assert.deepStrictEqual(buttons.map(b => b.parameters[0].payload), [`STORE:${c._id}:cod:yes:9001`, `STORE:${c._id}:cod:no:9001`]);
  assert.deepStrictEqual(createdTemplates[0].components[1].buttons.map(b => b.text), ['تأكيد الطلب', 'إلغاء الطلب']);

  // Another account cannot answer it
  assert.strictEqual((await stores.fromButton('OTHER', '966500000001', buttons[0].parameters[0].payload)).handled, false);
  const res = await stores.fromButton('T', '966500000001', buttons[0].parameters[0].payload);
  assert.deepStrictEqual(res, { handled: true, confirmed: true, moved: true });
  assert.deepStrictEqual(platformCalls, [{ orderId: '9001', status: 'in_progress' }]);
  assert.deepStrictEqual([sent[1].via, sent[1].text], ['text', 'شكراً! تم تأكيد طلبك رقم 1042 وبنشحنه قريباً 🚚'], 'a plain answer: the customer just wrote');

  // Tapped again: nothing more
  await stores.fromButton('T', '966500000001', buttons[1].parameters[0].payload);
  assert.strictEqual(platformCalls.length, 1);
  assert.strictEqual((await stores.fromButton('T', '966500000001', 'F:q:1')).handled, false, 'not ours');
});

test('cash on delivery (QR number): the question asks for 1 or 2, and "2" (or Arabic ٢) cancels the newest open question', async () => {
  await linkedStore({ channelId: 'qr1' });
  await stores.orderCreated('salla', M, order({ isCod: true }));
  assert.deepStrictEqual([sent[0].via, sent[0].channelId], ['text', 'qr1']);
  assert.match(sent[0].text, /للتأكيد أرسل 1، وللإلغاء أرسل 2$/);

  assert.strictEqual((await stores.fromQrText('T', 'qr1', '966500000001', 'شكراً')).handled, false, 'an ordinary message');
  assert.strictEqual((await stores.fromQrText('T', 'qr1', '966500000999', '2')).handled, false, 'another customer');
  const res = await stores.fromQrText('T', 'qr1', '966500000001', ' ٢ ');
  assert.deepStrictEqual([res.handled, res.confirmed], [true, false]);
  assert.deepStrictEqual(platformCalls, [{ orderId: '9001', status: 'canceled' }]);
  assert.match(sent[1].text, /تم إلغاء طلبك رقم 1042/);
  assert.strictEqual((await stores.fromQrText('T', 'qr1', '966500000001', '1')).handled, false, 'nothing open any more');
});

test('a platform that refuses the status change: the answer is kept and the team told to change it by hand', async () => {
  await linkedStore({ channelId: 'qr1' });
  require(fromRoot('src/modules/stores/salla/salla.api')).updateOrderStatus = async () => { throw new Error('403'); };
  await stores.orderCreated('salla', M, order({ isCod: true }));
  const res = await stores.fromQrText('T', 'qr1', '966500000001', '1');
  assert.deepStrictEqual([res.handled, res.moved], [true, false]);
  const [{ activity }] = await stores.list('T');
  assert.match(activity[0].reason, /change it by hand/);
  require(fromRoot('src/modules/stores/salla/salla.api')).updateOrderStatus = async (c, orderId, status) => { platformCalls.push({ orderId, status }); };
});

test('abandoned carts: reminders planned once each, sent when due, stopped by an order; none without the merchant\'s consent', async () => {
  await linkedStore({ marketingConsent: true, carts: { enabled: true } });
  const cart = { id: 'c77', customer: { firstName: 'محمد', phone: '966500000002' }, total: { amount: 320, currency: 'SAR' }, url: 'https://shop.example.com/cart/c77', abandonedAt: new Date(Date.now() - 2 * 3600e3) };
  assert.deepStrictEqual(await stores.cartAbandoned('salla', M, cart), { planned: 3 });
  assert.deepStrictEqual(await stores.cartAbandoned('salla', M, cart), { planned: 0 }, 'reported again: nothing new');

  // Two hours after the cart: only the first reminder is due
  const run = await stores.runDueJobs();
  assert.deepStrictEqual(run, { due: 1, sent: 1 });
  assert.match(sent[0].text, /أهلاً محمد 🌷 نسيت منتجات في سلتك بقيمة 320 ر.س/);
  assert.strictEqual(createdTemplates.at(-1).category, 'MARKETING');

  // The customer ordered: the other reminders stop
  await stores.orderCreated('salla', M, order({ id: '9002', customer: { firstName: 'محمد', phone: '966500000002' } }));
  assert.deepStrictEqual(jobs.rows.filter(j => j.state === 'CANCELED').map(j => j.step), [1, 2]);

  const c = await connections.findOne({ merchantId: M });
  c.settings.marketingConsent = false;
  await c.save();
  assert.deepStrictEqual(await stores.cartAbandoned('salla', M, { ...cart, id: 'c78' }), { planned: 0, reason: 'OFF' });
});

test('delivered: the status message now, the review request after the hours chosen', async () => {
  await linkedStore({ marketingConsent: true, review: { enabled: true, afterHours: 24 } });
  await stores.orderStatus('salla', M, order({ statusSlug: 'delivered' }));
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(jobs.rows.length, 1);
  assert.strictEqual((await stores.runDueJobs()).due, 0, 'not yet');
  const later = await stores.runDueJobs({ now: new Date(Date.now() + 25 * 3600e3) });
  assert.deepStrictEqual(later, { due: 1, sent: 1 });
  assert.match(sent[1].text, /كيف كانت تجربتك مع طلبك رقم 1042/);
});

test('nothing for a store not linked yet, switched off, or with no number; the app removed deletes keys and orders', async () => {
  await stores.authorized('salla', M, { accessToken: 'a', refreshToken: 'r' });
  assert.strictEqual((await stores.orderCreated('salla', M, order())).reason, 'NOT_READY', 'not linked');
  const c = await linkedStore({ channelId: null });
  assert.strictEqual((await stores.orderCreated('salla', M, order())).reason, 'NO_NUMBER');

  await stores.uninstalled('salla', M);
  const row = connections.rows.find(r => r._id === c._id);
  assert.deepStrictEqual([row.status, row.tokens.access, row.tokens.refresh], ['REMOVED', null, null]);
  assert.strictEqual(orders.rows.length, 0);
  assert.deepStrictEqual(await stores.list('T'), []);
});

test('the dashboard: settings saved only with one of the account\'s WhatsApp numbers; templates sent to Meta at once', async () => {
  const c = await linkedStore();
  await assert.rejects(stores.updateSettings('T', c._id, { channelId: 'web1' }), e => e.code === 'BAD_NUMBER');
  await assert.rejects(stores.updateSettings('T', c._id, { orderCreated: { enabled: true, text: '{x}' } }), e => e.code === 'INVALID_SETTINGS');
  await assert.rejects(stores.updateSettings('OTHER', c._id, {}), e => e.status === 404);
  const saved = await stores.updateSettings('T', c._id, { channelId: 'meta1' });
  assert.deepStrictEqual(Object.keys(saved.preparedTemplates).sort(), ['cod', 'orderCreated', 'status:delivered', 'status:shipped']);
  assert.strictEqual(saved.templates.orderCreated.status, 'APPROVED');
});
