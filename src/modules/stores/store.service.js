// Online stores connected to Wakeel through the platform's app store (Salla now, Zid next).
//
// 1. The merchant installs the Wakeel app on the platform: the platform hands us the store's keys
//    (installed / authorized), and a StoreConnection is made without a Wakeel account yet.
// 2. In the Wakeel dashboard the merchant asks for a link code and types it in the app's settings on the
//    platform: the platform tells us (settings), and the store is linked to that Wakeel account. The code
//    proves both: only the Wakeel account made it, only the store's admin can set the app's settings.
// 3. The merchant picks the number and the messages (stores/store.settings). Then each order event sends the
//    customer a message (stores/store.sender): order received, a status, the cash-on-delivery question whose
//    answer (a button on a Meta number, "1"/"2" on a QR number) moves the order's status on the platform,
//    cart reminders and a review request later (StoreJob, services/storeScheduler).
// Platform events arrive already in a common shape (see the platform's normalize file):
//   order: { id, reference, statusSlug, statusName, isCod, customer: { name, firstName, phone, email },
//            total: { amount, currency }, tracking: { number, url }, url }
//   cart:  { id, customer: { firstName, phone }, total: { amount, currency }, url, abandonedAt }
const crypto = require('crypto');
const logger = require('../../utils/logger');
const StoreConnection = require('../../models/mongo/StoreConnection');
const StoreOrder = require('../../models/mongo/StoreOrder');
const StoreJob = require('../../models/mongo/StoreJob');
const StoreLinkCode = require('../../models/mongo/StoreLinkCode');
const secretBox = require('../../utils/secretBox');
const { normalizeStoreSettings, DEFAULTS, STATUS_KEYS } = require('./store.settings');
const sender = require('./store.sender');

const PLATFORMS = ['salla', 'zid'];
const LINK_CODE_MS = 30 * 60 * 1000;
const COD_ANSWER_DAYS = 7;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
// Status slugs of the platforms → the message keys of store.settings
const STATUS_ALIASES = {
  in_progress: 'in_progress', processing: 'in_progress', under_review: null,
  shipped: 'shipped', delivering: 'shipped', in_delivery: 'shipped',
  delivered: 'delivered', completed: null, // "تم التنفيذ" is not "delivered": its children delivering / delivered are
  canceled: 'canceled', cancelled: 'canceled'
};
const CURRENCY = { SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', BHD: 'د.ب', QAR: 'ر.ق', OMR: 'ر.ع', EGP: 'ج.م', USD: '$' };

const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });
const hashCode = (code) => crypto.createHash('sha256').update(String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
const platformApi = (platform) => require(`./${platform}/${platform}.api`);

function money(total) {
  if (!total || total.amount === undefined || total.amount === null) return null;
  const n = Number(total.amount);
  const amount = Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(2)) : String(total.amount);
  return `${amount} ${CURRENCY[total.currency] || total.currency || ''}`.trim();
}

/** The slots of an order's messages */
function orderValues(connection, order) {
  return {
    name: order.customer?.firstName || order.customer?.name || '',
    order: order.reference || order.id,
    amount: money(order.total),
    tracking: order.tracking?.number || null,
    link: order.tracking?.url || order.url || null,
    store: connection.store?.name || null
  };
}

/** What the dashboard shows of a connection: never its keys */
function view(c) {
  return {
    id: String(c._id),
    platform: c.platform,
    status: c.status,
    store: { name: c.store?.name || null, domain: c.store?.domain || null },
    subscription: c.subscription || null,
    settings: normalizeStoreSettings({}, c.settings || DEFAULTS).settings,
    templates: Object.fromEntries(Object.entries(c.templates || {}).map(([k, t]) => [k, { status: t?.status || null, reason: t?.reason || null }])),
    activity: (c.activity || []).slice(-50).reverse(),
    installedAt: c.installedAt,
    linkedAt: c.linkedAt
  };
}

async function note(connectionId, entry) {
  await StoreConnection.updateOne({ _id: connectionId }, { $push: { activity: { $each: [{ at: new Date(), ...entry }], $slice: -50 } } }).catch(() => {});
}

class StoreService {
  // ─── Dashboard ──────────────────────────────────────────────────────

  async list(tenantId) {
    const rows = await StoreConnection.find({ tenantId, status: { $ne: 'REMOVED' } }).sort({ createdAt: 1 }).lean();
    return rows.map(view);
  }

  async _own(tenantId, id) {
    const c = /^[0-9a-f]{24}$/.test(String(id)) ? await StoreConnection.findOne({ _id: id, tenantId, status: { $ne: 'REMOVED' } }) : null;
    if (!c) throw httpError(404, 'Store not found');
    return c;
  }

  /** A one-time code to type in the app's settings on the platform (30 minutes) */
  async createLinkCode(tenantId, platform) {
    if (!PLATFORMS.includes(platform)) throw httpError(400, 'Unknown platform');
    const raw = Array.from(crypto.randomBytes(8), b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
    const code = `WK-${raw.slice(0, 4)}-${raw.slice(4)}`;
    const expiresAt = new Date(Date.now() + LINK_CODE_MS);
    await StoreLinkCode.create({ tenantId, platform, codeHash: hashCode(code), expiresAt });
    return { code, expiresAt };
  }

  async updateSettings(tenantId, id, input = {}) {
    const c = await this._own(tenantId, id);
    const { settings, errors } = normalizeStoreSettings(input, c.settings || DEFAULTS);
    if (errors.length) throw httpError(400, errors.join(' · '), 'INVALID_SETTINGS');
    if (settings.channelId) {
      const prisma = require('../../config/prisma');
      const channel = await prisma.whatsAppChannel.findFirst({ where: { id: settings.channelId, tenantId } });
      if (!channel || !['META_CLOUD', 'BAILEYS'].includes(channel.providerType)) throw httpError(400, 'Pick one of your WhatsApp numbers (official or QR)', 'BAD_NUMBER');
    }
    c.settings = settings;
    c.markModified('settings');
    await c.save();
    // On a Meta number the templates go to Meta now, so they are approved by the first order
    const templates = await sender.prepareTemplates(c.toObject()).catch(e => { logger.warn(`[Stores] Templates: ${e.message}`); return {}; });
    return { ...view((await StoreConnection.findById(c._id).lean()) || c.toObject()), preparedTemplates: templates };
  }

  /** The store's own order statuses (custom ones too), for the cash-on-delivery choices */
  async statuses(tenantId, id) {
    const c = await this._own(tenantId, id);
    return platformApi(c.platform).listStatuses(c);
  }

  /** The store stays installed on the platform but leaves this Wakeel account */
  async unlink(tenantId, id) {
    const c = await this._own(tenantId, id);
    await StoreConnection.updateOne({ _id: c._id }, { $set: { tenantId: null, linkedAt: null } });
    await StoreJob.updateMany({ connectionId: c._id, state: 'PENDING' }, { $set: { state: 'CANCELED', result: 'unlinked' } });
    return { unlinked: true };
  }

  // ─── Platform events ────────────────────────────────────────────────

  async _connection(platform, merchantId) {
    return StoreConnection.findOne({ platform, merchantId: String(merchantId) });
  }

  /** The app was installed, or its keys were given again (Salla: app.store.authorize) */
  async authorized(platform, merchantId, { accessToken, refreshToken, expiresAt, scope }, store = null) {
    const set = {
      status: 'ACTIVE',
      removedAt: null,
      'tokens.access': accessToken ? secretBox.seal(accessToken) : null,
      'tokens.refresh': refreshToken ? secretBox.seal(refreshToken) : null,
      'tokens.expiresAt': expiresAt || null,
      'tokens.scope': scope || null
    };
    if (store) for (const [k, v] of Object.entries(store)) if (v) set[`store.${k}`] = v;
    const c = await StoreConnection.findOneAndUpdate(
      { platform, merchantId: String(merchantId) },
      { $set: set, $setOnInsert: { installedAt: new Date(), settings: DEFAULTS } },
      { upsert: true, returnDocument: 'after' }
    );
    // The owner's details (name, email, mobile) for the dashboard; not needed to work
    if (!store) {
      platformApi(platform).storeInfo(c).then(info => info && StoreConnection.updateOne({ _id: c._id }, { $set: Object.fromEntries(Object.entries(info).filter(([, v]) => v).map(([k, v]) => [`store.${k}`, v])) }))
        .catch(e => logger.warn(`[Stores] ${platform}:${merchantId} store details: ${e.message}`));
    }
    await note(c._id, { kind: 'installed' });
    return c;
  }

  async installed(platform, merchantId, store = {}) {
    const set = Object.fromEntries(Object.entries(store).filter(([, v]) => v).map(([k, v]) => [`store.${k}`, v]));
    await StoreConnection.updateOne({ platform, merchantId: String(merchantId) }, { $set: set, $setOnInsert: { installedAt: new Date(), settings: DEFAULTS } }, { upsert: true });
  }

  /** The app was removed: its keys are deleted at once, and the orders kept for its messages */
  async uninstalled(platform, merchantId) {
    const c = await this._connection(platform, merchantId);
    if (!c) return;
    await StoreConnection.updateOne({ _id: c._id }, { $set: { status: 'REMOVED', removedAt: new Date(), 'tokens.access': null, 'tokens.refresh': null, 'tokens.expiresAt': null } });
    await StoreJob.updateMany({ connectionId: c._id, state: 'PENDING' }, { $set: { state: 'CANCELED', result: 'app removed' } });
    await StoreOrder.deleteMany({ connectionId: c._id });
    await note(c._id, { kind: 'removed' });
  }

  async subscription(platform, merchantId, { plan = null, state = null, endsAt = null } = {}) {
    await StoreConnection.updateOne({ platform, merchantId: String(merchantId) }, {
      $set: { subscription: { plan, state, endsAt, updatedAt: new Date() } }
    });
  }

  /** The merchant saved the app's settings on the platform: a link code there links the store */
  async settingsSaved(platform, merchantId, { linkCode } = {}) {
    if (!linkCode) return { linked: false };
    const found = await StoreLinkCode.findOneAndDelete({ platform, codeHash: hashCode(linkCode), expiresAt: { $gt: new Date() } });
    const c = await this._connection(platform, merchantId);
    if (!found || !c) {
      if (c) await note(c._id, { kind: 'link_failed', detail: 'The link code is wrong or expired' });
      return { linked: false };
    }
    await StoreConnection.updateOne({ _id: c._id }, { $set: { tenantId: found.tenantId, linkedAt: new Date(), status: c.status === 'REMOVED' ? 'ACTIVE' : c.status } });
    await note(c._id, { kind: 'linked' });
    try {
      require('../../services/socket.service').emitToTenant(found.tenantId, 'store_linked', { platform, id: String(c._id) });
    } catch (e) { /* the page refreshes anyway */ }
    return { linked: true, tenantId: found.tenantId };
  }

  /** Whether a linked, working store sends messages now */
  _ready(c) {
    return c && c.tenantId && c.status === 'ACTIVE' && c.settings?.enabled !== false;
  }

  async orderCreated(platform, merchantId, order) {
    const c = await this._connection(platform, merchantId);
    if (!this._ready(c) || !order?.id) return { sent: false, reason: 'NOT_READY' };
    const phone = order.customer?.phone || null;
    const row = await StoreOrder.findOneAndUpdate(
      { connectionId: c._id, orderId: String(order.id) },
      { $setOnInsert: { tenantId: c.tenantId, reference: order.reference || null, phone, customerName: order.customer?.name || null, status: order.statusSlug || null, sent: {} } },
      { upsert: true, returnDocument: 'after' }
    );
    // The customer ordered: their cart reminders stop
    if (phone) await StoreJob.updateMany({ connectionId: c._id, kind: 'cart', phone, state: 'PENDING' }, { $set: { state: 'CANCELED', result: 'ordered' } });
    if (row.sent?.created) return { sent: false, reason: 'ALREADY_SENT' };

    const s = c.settings || DEFAULTS;
    const values = orderValues(c, order);
    let key = null;
    if (order.isCod && s.cod?.enabled) key = 'cod';
    else if (s.orderCreated?.enabled) key = 'orderCreated';
    if (!key) return { sent: false, reason: 'OFF' };

    // Claimed before sending, so two deliveries of the same event send once
    const claimed = await StoreOrder.updateOne({ _id: row._id, 'sent.created': { $exists: false } }, { $set: { 'sent.created': new Date() } });
    if (!claimed.modifiedCount) return { sent: false, reason: 'ALREADY_SENT' };
    const result = await sender.send(c.toObject(), key, phone, values, { orderId: String(order.id) });
    if (result.sent && key === 'cod') {
      await StoreOrder.updateOne({ _id: row._id }, { $set: { 'cod.state': 'ASKED', 'cod.askedAt': new Date(), 'cod.channelId': result.channelId } });
    }
    if (!result.sent) await StoreOrder.updateOne({ _id: row._id }, { $unset: { 'sent.created': '' } });
    await note(c._id, { kind: key, order: values.order, sent: result.sent, reason: result.reason || null, detail: result.detail || null });
    return result;
  }

  async orderStatus(platform, merchantId, order) {
    const c = await this._connection(platform, merchantId);
    if (!this._ready(c) || !order?.id) return { sent: false, reason: 'NOT_READY' };
    const statusKey = STATUS_ALIASES[order.statusSlug] ?? (STATUS_KEYS.includes(order.statusSlug) ? order.statusSlug : null);
    const phone = order.customer?.phone || null;
    const row = await StoreOrder.findOneAndUpdate(
      { connectionId: c._id, orderId: String(order.id) },
      { $set: { status: order.statusSlug || null }, $setOnInsert: { tenantId: c.tenantId, reference: order.reference || null, phone, customerName: order.customer?.name || null, sent: {} } },
      { upsert: true, returnDocument: 'after' }
    );
    if (!statusKey) return { sent: false, reason: 'NO_MESSAGE_FOR_STATUS' };
    const s = c.settings || DEFAULTS;
    const values = orderValues(c, order);

    // Delivered: the review request later (marketing: only with the merchant's confirmation of consent)
    if (statusKey === 'delivered' && s.review?.enabled && s.marketingConsent && (row.phone || phone)) {
      await StoreJob.updateOne(
        { connectionId: c._id, kind: 'review', key: String(order.id), step: 0 },
        { $setOnInsert: { phone: row.phone || phone, runAt: new Date(Date.now() + (s.review.afterHours || 24) * 3600e3), state: 'PENDING', values } },
        { upsert: true }
      );
    }
    if (!s.statuses?.[statusKey]?.enabled) return { sent: false, reason: 'OFF' };
    const field = `sent.status:${statusKey}`;
    const claimed = await StoreOrder.updateOne({ _id: row._id, [field]: { $exists: false } }, { $set: { [field]: new Date() } });
    if (!claimed.modifiedCount) return { sent: false, reason: 'ALREADY_SENT' };
    // The number saved from the new order (Salla's status payload has the mobile without its country code)
    const result = await sender.send(c.toObject(), `status:${statusKey}`, row.phone || phone, values);
    if (!result.sent) await StoreOrder.updateOne({ _id: row._id }, { $unset: { [field]: '' } });
    await note(c._id, { kind: `status:${statusKey}`, order: values.order, sent: result.sent, reason: result.reason || null, detail: result.detail || null });
    return result;
  }

  /** A cart left without an order: its reminders are planned (each once, however often the platform reports it) */
  async cartAbandoned(platform, merchantId, cart) {
    const c = await this._connection(platform, merchantId);
    if (!this._ready(c) || !cart?.id) return { planned: 0, reason: 'NOT_READY' };
    const s = c.settings || DEFAULTS;
    if (!s.carts?.enabled || !s.marketingConsent) return { planned: 0, reason: 'OFF' };
    const phone = cart.customer?.phone;
    if (!phone) return { planned: 0, reason: 'NO_PHONE' };
    const from = cart.abandonedAt ? new Date(cart.abandonedAt) : new Date();
    const values = { name: cart.customer?.firstName || '', amount: money(cart.total), link: cart.url || null, store: c.store?.name || null };
    let planned = 0;
    for (const [step, conf] of (s.carts.steps || []).entries()) {
      const res = await StoreJob.updateOne(
        { connectionId: c._id, kind: 'cart', key: String(cart.id), step },
        { $setOnInsert: { phone, runAt: new Date(from.getTime() + conf.afterMinutes * 60e3), state: 'PENDING', values: { ...values, coupon: conf.coupon || null } } },
        { upsert: true }
      );
      planned += res.upsertedCount || 0;
    }
    return { planned };
  }

  /** Messages whose time came (services/storeScheduler, one process at a time) */
  async runDueJobs({ limit = 100, now = new Date() } = {}) {
    const jobs = await StoreJob.find({ state: 'PENDING', runAt: { $lte: now } }).sort({ runAt: 1 }).limit(limit).lean();
    let sent = 0;
    for (const job of jobs) {
      // Taken by this run only
      const taken = await StoreJob.updateOne({ _id: job._id, state: 'PENDING' }, { $set: { state: 'DONE' } });
      if (!taken.modifiedCount) continue;
      const c = await StoreConnection.findById(job.connectionId);
      const s = c?.settings || DEFAULTS;
      let result;
      if (!this._ready(c)) result = { sent: false, reason: 'NOT_READY' };
      else if (job.kind === 'cart' && (!s.carts?.enabled || !s.marketingConsent)) result = { sent: false, reason: 'OFF' };
      else if (job.kind === 'review' && (!s.review?.enabled || !s.marketingConsent)) result = { sent: false, reason: 'OFF' };
      else result = await sender.send(c.toObject(), job.kind === 'cart' ? `cart:${job.step}` : 'review', job.phone, job.values || {});
      await StoreJob.updateOne({ _id: job._id }, { $set: { state: result.sent ? 'DONE' : (result.reason === 'OFF' || result.reason === 'NOT_READY' ? 'CANCELED' : 'FAILED'), result: result.reason || 'sent' } });
      if (c) await note(c._id, { kind: job.kind === 'cart' ? `cart:${job.step}` : 'review', order: job.values?.order || null, sent: result.sent, reason: result.reason || null, detail: result.detail || null });
      if (result.sent) sent++;
    }
    return { due: jobs.length, sent };
  }

  // ─── The customer's answer to the cash-on-delivery question ─────────

  /**
   * answer: 'yes' | 'no'. Found by the button's order (Meta number) or as the newest question still open to
   * this phone on the number it came to (QR number). The order's status moves on the platform; the customer
   * gets the merchant's answer. Returns { handled } (false: not an answer to a question of ours).
   */
  async codAnswer({ tenantId, channelId, phone, answer, connectionId = null, orderId = null }) {
    const since = new Date(Date.now() - COD_ANSWER_DAYS * 24 * 3600e3);
    const query = connectionId && orderId
      ? { connectionId, orderId: String(orderId), tenantId }
      : { tenantId, phone, 'cod.state': 'ASKED', 'cod.askedAt': { $gte: since }, ...(channelId && { 'cod.channelId': channelId }) };
    const row = await StoreOrder.findOne(query).sort({ 'cod.askedAt': -1 });
    if (!row || row.cod?.state !== 'ASKED') return { handled: !!row };
    const c = await StoreConnection.findById(row.connectionId);
    if (!c || String(c.tenantId) !== String(tenantId)) return { handled: false };

    const confirmed = answer === 'yes';
    const claimed = await StoreOrder.updateOne({ _id: row._id, 'cod.state': 'ASKED' }, { $set: { 'cod.state': confirmed ? 'CONFIRMED' : 'CANCELED', 'cod.answeredAt': new Date() } });
    if (!claimed.modifiedCount) return { handled: true };
    const s = c.settings || DEFAULTS;
    let moved = null;
    try {
      await platformApi(c.platform).updateOrderStatus(c, row.orderId, confirmed ? s.cod.confirmStatus : s.cod.cancelStatus);
      moved = true;
    } catch (err) {
      moved = false;
      logger.warn(`[Stores] ${c.platform}:${c.merchantId} order ${row.orderId} status: ${err.message}`);
    }
    const values = { name: (row.customerName || '').split(' ')[0], order: row.reference || row.orderId, store: c.store?.name || null };
    const reply = await sender.send(c.toObject(), confirmed ? 'cod:confirmed' : 'cod:canceled', phone, values, { reply: true });
    await note(c._id, { kind: confirmed ? 'cod:confirmed' : 'cod:canceled', order: values.order, sent: reply.sent, reason: moved ? null : 'The order status could not be changed on the store: change it by hand', detail: reply.reason || null });
    return { handled: true, confirmed, moved };
  }

  /** A template button tapped on a Meta number (chat.service): ours start with STORE: */
  async fromButton(tenantId, phone, interactiveId) {
    const m = String(interactiveId || '').match(/^STORE:([0-9a-f]{24}):cod:(yes|no):(.+)$/);
    if (!m) return { handled: false };
    return this.codAnswer({ tenantId, phone, answer: m[2], connectionId: m[1], orderId: m[3] });
  }

  /** A text to a QR number (session.manager): "1" / "2" (or the words) answer an open question */
  async fromQrText(tenantId, channelId, phone, text) {
    const t = String(text || '').trim().replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[إأآ]/g, 'ا');
    const answer = /^(1|نعم|تاكيد|اكد|موافق)$/.test(t) ? 'yes' : /^(2|لا|الغاء|الغي)$/.test(t) ? 'no' : null;
    if (!answer) return { handled: false };
    return this.codAnswer({ tenantId, channelId, phone, answer });
  }
}

module.exports = new StoreService();
module.exports.view = view;
module.exports.orderValues = orderValues;
module.exports.money = money;
module.exports.hashCode = hashCode;
module.exports.PLATFORMS = PLATFORMS;
