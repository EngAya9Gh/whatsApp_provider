// Payment links from Live Chat: a team member types the amount and what it is for, the customer gets a
// "Pay now" button in the conversation and pays on the gateway's page (mada, Apple Pay, cards…), and the
// conversation shows when it is paid.
//
// The business connects ITS OWN gateway account (Moyasar or Tap) with its secret key: the money goes
// straight to the business, never through Wakeel.
//
// "Paid" is only ever what the gateway itself answers when asked by id with the business's key. The
// notifications (the gateway's POST, the customer coming back from the payment page) and the scheduler
// (services/paymentScheduler.js, when a notification was missed) only make Wakeel ask.
const mongoose = require('mongoose');
const logger = require('../../utils/logger');
const secretBox = require('../../utils/secretBox');
const socketService = require('../../services/socket.service');
const ChatThread = require('../../models/mongo/ChatThread');
const ChatMessage = require('../../models/mongo/ChatMessage');
const ChatSettings = require('../../models/mongo/ChatSettings');
const PaymentGateway = require('../../models/mongo/PaymentGateway');
const PaymentLink = require('../../models/mongo/PaymentLink');
const { gatewaysFor, KEY_PATTERN, decimalsOf, toMinor, httpError } = require('./payment.gateways');

const PROVIDERS = ['moyasar', 'tap'];
const PROVIDER_NAMES = { moyasar: 'Moyasar', tap: 'Tap' };
const CURRENCIES = ['SAR', 'AED', 'KWD', 'BHD', 'QAR', 'OMR', 'JOD', 'EGP', 'USD', 'EUR', 'GBP'];
const OPEN = ['pending', 'failed']; // the customer can still pay
const MAX_AMOUNT = 1000000;
const DESCRIPTION_MAX = 200;
const NOTE_MAX = 300;
const REFERENCE_MAX = 100;
const HOURS = { min: 1, max: 30 * 24, fallback: 72 };
const DAY_MS = 24 * 60 * 60 * 1000;

const bad = (message, code = 'INVALID_PAYMENT_LINK') => httpError(400, message, code);
const appUrl = () => String(process.env.APP_URL || '').replace(/\/+$/, '');
const notifyUrl = (id) => `${appUrl()}/api/v1/payments/notify/${id}`;
const returnUrl = (id) => `${appUrl()}/api/v1/payments/return/${id}`;

// ── Wording of the messages ─────────────────────────────────────────────────
const SYMBOL_AR = { SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', BHD: 'د.ب', QAR: 'ر.ق', OMR: 'ر.ع', JOD: 'د.أ', EGP: 'ج.م' };
function money(amount, currency, lang) {
  const d = decimalsOf(currency);
  const n = Number(amount).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  return lang === 'ar' ? `${n} ${SYMBOL_AR[currency] || currency}` : `${currency} ${n}`;
}
function when(date, timeZone, lang) {
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-ca-gregory-nu-latn' : 'en-US', {
      timeZone, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit'
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}
const buttonText = (lang) => (lang === 'ar' ? 'ادفع الآن' : 'Pay now');

/** The message the customer gets with the "Pay now" button (the amount always comes from the link itself) */
function linkMessage(link, { timeZone, note }) {
  const ar = link.lang === 'ar';
  const lines = [
    ar ? '💳 طلب دفع' : '💳 Payment request',
    link.description,
    `${ar ? 'المبلغ' : 'Amount'}: ${money(link.amount, link.currency, link.lang)}`
  ];
  if (note) lines.push('', note);
  lines.push(
    '',
    ar ? `الرابط صالح حتى ${when(link.expiresAt, timeZone, 'ar')}` : `Valid until ${when(link.expiresAt, timeZone, 'en')}`,
    ar ? 'ادفع بأمان من الزر أدناه 👇' : 'Pay securely with the button below 👇'
  );
  return lines.join('\n');
}
const receiptText = (link) => (link.lang === 'ar'
  ? `✅ وصلتنا دفعتك ${money(link.amount, link.currency, 'ar')} (${link.description}). شكراً لك!`
  : `✅ We received your payment of ${money(link.amount, link.currency, 'en')} (${link.description}). Thank you!`);
const paidNote = (link) => (link.lang === 'ar'
  ? `💳 دفع العميل ${money(link.amount, link.currency, 'ar')} ✅\n${link.description}\nعبر ${PROVIDER_NAMES[link.provider]}`
  : `💳 The customer paid ${money(link.amount, link.currency, 'en')} ✅\n${link.description}\nvia ${PROVIDER_NAMES[link.provider]}`);

// ── Views ───────────────────────────────────────────────────────────────────
function gatewayView(gw) {
  const base = { providers: PROVIDERS, currencies: CURRENCIES };
  if (!gw) return { ...base, connected: false };
  return {
    ...base,
    connected: true,
    provider: gw.provider,
    providerName: PROVIDER_NAMES[gw.provider],
    keyHint: gw.keyHint,
    live: !!gw.live,
    currency: gw.currency,
    autoReceipt: gw.autoReceipt !== false,
    connectedAt: gw.connectedAt
  };
}

/** What the chat message keeps about its link (ChatMessage.payment) */
const paymentInfo = (link) => ({
  linkId: String(link._id),
  provider: link.provider,
  live: !!link.live,
  amount: link.amount,
  currency: link.currency,
  description: link.description,
  status: link.status,
  expiresAt: link.expiresAt,
  paidAt: link.paidAt || null
});

const linkView = (link, contact) => ({
  id: String(link._id),
  threadId: String(link.threadId),
  messageId: link.messageId ? String(link.messageId) : null,
  provider: link.provider,
  providerName: PROVIDER_NAMES[link.provider],
  live: !!link.live,
  url: link.url,
  amount: link.amount,
  currency: link.currency,
  description: link.description,
  reference: link.reference || null,
  lang: link.lang,
  status: link.status,
  createdBy: link.createdBy,
  createdByName: link.createdByName,
  createdAt: link.createdAt,
  expiresAt: link.expiresAt,
  paidAt: link.paidAt,
  checkedAt: link.checkedAt,
  ...(contact !== undefined ? { contact } : {})
});

const keyHint = (key) => `${key.slice(0, 8)}••••${key.slice(-4)}`;

async function timeZoneOf(tenantId) {
  const settings = await ChatSettings.findOne({ tenantId }).select('timezone').lean();
  return settings?.timezone || 'Asia/Riyadh';
}

class PaymentService {
  constructor({ http } = {}) {
    this.gateways = gatewaysFor(http);
  }

  _key(gw) {
    try {
      return secretBox.open(gw.secretKey);
    } catch {
      throw httpError(409, 'The saved gateway key can no longer be read. Connect the gateway again.', 'PAYMENTS_RECONNECT');
    }
  }

  // ── The business's gateway (Payments page, settings managers) ──
  async gateway(tenantId) {
    return gatewayView(await PaymentGateway.findOne({ tenantId }).lean());
  }

  /**
   * Connects the gateway, or changes its settings.
   * { provider, secretKey, currency, autoReceipt } — without secretKey only currency / autoReceipt change.
   */
  async connect(tenantId, input = {}, memberKey = null) {
    const existing = await PaymentGateway.findOne({ tenantId }).lean();
    const provider = input.provider || existing?.provider;
    if (!PROVIDERS.includes(provider)) throw bad('Choose Moyasar or Tap');
    const currency = String(input.currency || existing?.currency || 'SAR').toUpperCase();
    if (!CURRENCIES.includes(currency)) throw bad('This currency is not supported');
    const autoReceipt = input.autoReceipt === undefined ? existing?.autoReceipt !== false : !!input.autoReceipt;
    const key = String(input.secretKey || '').trim();

    if (!key) {
      if (!existing) throw bad('Paste the secret key of your gateway account', 'PAYMENT_KEY_MISSING');
      if (provider !== existing.provider) throw bad(`Paste the secret key of your ${PROVIDER_NAMES[provider]} account`, 'PAYMENT_KEY_MISSING');
      const saved = await PaymentGateway.findOneAndUpdate({ tenantId }, { $set: { currency, autoReceipt } }, { new: true }).lean();
      return gatewayView(saved);
    }
    if (/^pk_/.test(key)) throw bad('This is the publishable key. Paste the secret key: it starts with sk_', 'PAYMENT_KEY_PUBLISHABLE');
    if (!KEY_PATTERN.test(key)) throw bad('The secret key starts with sk_live_ (or sk_test_ for testing)', 'PAYMENT_KEY_INVALID');

    await this.gateways[provider].check(key);
    const saved = await PaymentGateway.findOneAndUpdate(
      { tenantId },
      {
        $set: {
          provider,
          secretKey: secretBox.seal(key),
          keyHint: keyHint(key),
          live: key.startsWith('sk_live_'),
          currency,
          autoReceipt,
          connectedBy: memberKey,
          connectedAt: new Date()
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    logger.info(`[Payments] Tenant ${tenantId} connected ${PROVIDER_NAMES[provider]} (${saved.live ? 'live' : 'test'})`);
    return gatewayView(saved);
  }

  async disconnect(tenantId) {
    await PaymentGateway.deleteOne({ tenantId });
    return gatewayView(null);
  }

  // ── Links ──
  /**
   * Creates the link at the gateway and sends it in the conversation.
   * { amount, description, reference, note, expiresInHours, lang: 'ar' | 'en' } → { link, message }
   * reference: the order number in the business's own system (optional), sent back with the payment.* webhooks
   * member: { key, senderId, name }
   */
  async createLink(tenantId, threadId, input = {}, member = {}) {
    const gw = await PaymentGateway.findOne({ tenantId }).lean();
    if (!gw) throw httpError(409, 'Connect a payment gateway first (Payments page).', 'PAYMENTS_NOT_CONNECTED');

    const currency = gw.currency || 'SAR';
    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw bad('Enter the amount');
    if (amount > MAX_AMOUNT) throw bad(`The amount can be up to ${MAX_AMOUNT.toLocaleString('en-US')}`);
    const scaled = amount * 10 ** decimalsOf(currency);
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) throw bad(`${currency} amounts have up to ${decimalsOf(currency)} digits after the point`);
    const description = String(input.description || '').trim().replace(/\s+/g, ' ');
    if (!description) throw bad('Write what the payment is for');
    if (description.length > DESCRIPTION_MAX) throw bad(`The description can have up to ${DESCRIPTION_MAX} characters`);
    const reference = String(input.reference ?? '').trim() || null;
    if (reference && reference.length > REFERENCE_MAX) throw bad(`The order number can have up to ${REFERENCE_MAX} characters`);
    const note = String(input.note || '').trim();
    if (note.length > NOTE_MAX) throw bad(`The note can have up to ${NOTE_MAX} characters`);
    const hours = input.expiresInHours === undefined || input.expiresInHours === null ? HOURS.fallback : Math.round(Number(input.expiresInHours));
    if (!Number.isFinite(hours) || hours < HOURS.min || hours > HOURS.max) throw bad('The link can stay valid from 1 hour to 30 days');
    const lang = input.lang === 'en' ? 'en' : 'ar';

    if (!mongoose.isValidObjectId(threadId)) throw httpError(404, 'Conversation not found');
    const thread = await ChatThread.findOne({ _id: threadId, tenantId }).select('contactName contactPhone').lean();
    if (!thread) throw httpError(404, 'Conversation not found');

    const key = this._key(gw);
    const gateway = this.gateways[gw.provider];
    const link = await PaymentLink.create({
      tenantId,
      threadId: thread._id,
      provider: gw.provider,
      live: !!gw.live,
      amount,
      currency,
      description,
      reference,
      lang,
      createdBy: member.key || null,
      createdByName: member.name || null,
      expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000)
    });

    let invoice;
    try {
      // A WhatsApp number (up to 15 digits) helps Tap's checkout; Instagram / Messenger ids are longer
      const phone = /^\d{8,15}$/.test(String(thread.contactPhone || '')) ? thread.contactPhone : null;
      invoice = await gateway.create(key, {
        amount, currency, description, expiresAt: link.expiresAt, linkId: link._id,
        notifyUrl: notifyUrl(link._id), returnUrl: returnUrl(link._id),
        customer: { name: thread.contactName, phone }
      });
    } catch (err) {
      await PaymentLink.deleteOne({ _id: link._id });
      throw err;
    }
    link.providerId = invoice.id;
    link.url = invoice.url;
    link.status = 'pending';
    await link.save();

    const chatService = require('../chat/chat.service');
    let message;
    try {
      message = await chatService.sendMessage(
        tenantId,
        String(thread._id),
        {
          interactive: { body: linkMessage(link, { timeZone: await timeZoneOf(tenantId), note }), link: { text: buttonText(lang), url: invoice.url } },
          senderId: member.senderId || null,
          senderKey: member.key || null
        },
        { payment: paymentInfo(link) }
      );
    } catch (err) {
      // Nothing reached the customer: the link is withdrawn so it cannot be paid by accident
      gateway.cancel(key, invoice.id).catch(e => logger.warn(`[Payments] Could not cancel unsent link ${link._id}: ${e.message}`));
      await PaymentLink.updateOne({ _id: link._id }, { $set: { status: 'canceled' } });
      throw err;
    }
    await PaymentLink.updateOne({ _id: link._id }, { $set: { messageId: message._id } });
    link.messageId = message._id;
    logger.info(`[Payments] Link ${link._id} sent in thread ${threadId}: ${amount} ${currency} (${gw.provider})`);
    return { link: linkView(link), message };
  }

  /** Asks the gateway for one link's status now (a team member's "Check" button) */
  async refresh(tenantId, linkId, threadId = null) {
    const link = await this._find(tenantId, linkId, threadId);
    return this.check(link);
  }

  /** Withdraws an unpaid link at the gateway */
  async cancel(tenantId, linkId, threadId = null) {
    const link = await this._find(tenantId, linkId, threadId);
    if (!OPEN.includes(link.status)) throw bad('Only an unpaid link can be canceled');
    const gw = await PaymentGateway.findOne({ tenantId: link.tenantId }).lean();
    if (!gw || gw.provider !== link.provider) throw httpError(409, 'The gateway that created this link is no longer connected.', 'PAYMENTS_NOT_CONNECTED');
    try {
      await this.gateways[link.provider].cancel(this._key(gw), link.providerId);
    } catch (err) {
      // It may have been paid meanwhile: show what the gateway says
      await this.check(link).catch(() => {});
      throw err;
    }
    return this._apply(link, { status: 'canceled', providerStatus: 'canceled by the team' }, gw);
  }

  async _find(tenantId, linkId, threadId) {
    if (!mongoose.isValidObjectId(linkId)) throw httpError(404, 'Payment link not found');
    const filter = { _id: linkId, tenantId };
    if (threadId) filter.threadId = threadId;
    const link = await PaymentLink.findOne(filter).lean();
    if (!link) throw httpError(404, 'Payment link not found');
    return link;
  }

  /** The gateway's answer for this link, applied (link: a lean PaymentLink) */
  async check(link) {
    if (!link.providerId) return linkView(link);
    const gw = await PaymentGateway.findOne({ tenantId: link.tenantId }).lean();
    if (!gw || gw.provider !== link.provider) {
      // The gateway that made it was disconnected: nothing to ask (the scheduler moves on to other links)
      await PaymentLink.updateOne({ _id: link._id }, { $set: { checkedAt: new Date() } });
      return linkView(link);
    }
    let result;
    try {
      result = await this.gateways[link.provider].fetch(this._key(gw), link.providerId);
    } catch (err) {
      await PaymentLink.updateOne({ _id: link._id }, { $set: { checkedAt: new Date() } });
      throw err;
    }
    return this._apply(link, result, gw);
  }

  async _apply(link, result, gw) {
    let status = result.status;
    // Paid means paid in full, in the link's currency
    if ((status === 'paid' || status === 'refunded') && result.amountMinor !== undefined
      && (result.amountMinor !== toMinor(link.amount, link.currency) || result.currency !== link.currency)) {
      logger.error(`[Payments] Link ${link._id}: ${link.provider} reports ${result.amountMinor} ${result.currency}, expected ${toMinor(link.amount, link.currency)} ${link.currency}; not marked paid`);
      status = link.status;
    }
    const now = new Date();
    if (status === link.status) {
      await PaymentLink.updateOne({ _id: link._id }, { $set: { checkedAt: now, providerStatus: result.providerStatus || link.providerStatus } });
      return linkView({ ...link, checkedAt: now });
    }

    const set = { status, providerStatus: result.providerStatus || null, checkedAt: now };
    if (status === 'paid' && !link.paidAt) set.paidAt = result.paidAt || now;
    // Only one caller announces a change (a notification and the scheduler can arrive together)
    const updated = await PaymentLink.findOneAndUpdate({ _id: link._id, status: link.status }, { $set: set }, { new: true }).lean();
    if (!updated) return linkView(await PaymentLink.findById(link._id).lean());
    logger.info(`[Payments] Link ${link._id}: ${link.status} → ${status}`);
    await this._announce(updated, gw).catch(err => logger.error(`[Payments] Announcing link ${link._id} failed: ${err.message}`));
    return linkView(updated);
  }

  /** The chat shows the new status; a payment also leaves a team note and (setting) thanks the customer */
  async _announce(link, gw) {
    const tenantId = link.tenantId;
    if (link.messageId) {
      await ChatMessage.updateOne({ _id: link.messageId }, { $set: { 'payment.status': link.status, 'payment.paidAt': link.paidAt || null } });
    }
    socketService.emitToTenant(tenantId, 'payment_updated', {
      threadId: String(link.threadId),
      messageId: link.messageId ? String(link.messageId) : null,
      linkId: String(link._id),
      status: link.status,
      paidAt: link.paidAt || null
    });
    // The business's own system (an online shop…): payment.paid / payment.expired / payment.canceled
    await require('../webhooks/webhook.events').paymentChanged(tenantId, link);
    if (link.status !== 'paid') return;

    const note = await ChatMessage.create({
      threadId: link.threadId,
      direction: 'OUTBOUND',
      type: 'INTERNAL_NOTE',
      content: paidNote(link),
      status: 'READ',
      isInternal: true,
      isAutomated: true,
      source: 'PAYMENT'
    });
    const noteData = note.toObject();
    noteData.id = String(note._id);
    socketService.emitToTenant(tenantId, 'new_chat_message', noteData);

    if (gw?.autoReceipt === false || link.receiptSentAt) return;
    // Within the customer's 24 hours only: a receipt is never worth a paid template
    const thread = await ChatThread.findById(link.threadId).select('lastInboundAt').lean();
    if (!thread?.lastInboundAt || Date.now() - new Date(thread.lastInboundAt).getTime() > DAY_MS) return;
    const claimed = await PaymentLink.updateOne({ _id: link._id, receiptSentAt: null }, { $set: { receiptSentAt: new Date() } });
    if (!claimed.modifiedCount) return;
    try {
      await require('../chat/chat.service').sendMessage(tenantId, String(link.threadId), { content: receiptText(link), isAutomated: true });
    } catch (err) {
      logger.warn(`[Payments] Receipt for link ${link._id} not sent: ${err.message}`);
    }
  }

  // ── Notifications from outside ──
  /** The gateway's POST for a link (callback_url / post.url) or the customer back from the payment page */
  async notify(linkId) {
    if (!mongoose.isValidObjectId(linkId)) return null;
    const link = await PaymentLink.findById(linkId).lean();
    if (!link) return null;
    // Public address: the gateway is asked at most once every 2 seconds per link, however often it is called
    if (link.checkedAt && Date.now() - new Date(link.checkedAt).getTime() < 2000) return link;
    try {
      await this.check(link);
    } catch (err) {
      logger.warn(`[Payments] Check after a notification for ${linkId} failed: ${err.message}`);
    }
    return PaymentLink.findById(linkId).lean();
  }

  /** A webhook set up in the gateway's dashboard: the invoice (Tap, Moyasar callback) or a Moyasar payment event */
  async webhook(provider, body = {}) {
    if (!PROVIDERS.includes(provider)) return { handled: false };
    const ids = [body.id, body.invoice_id, body.data?.invoice_id, body.data?.id].filter(v => typeof v === 'string' && v.length <= 100);
    if (!ids.length) return { handled: false };
    const link = await PaymentLink.findOne({ provider, providerId: { $in: ids } }).lean();
    if (!link) return { handled: false };
    await this.check(link).catch(err => logger.warn(`[Payments] Webhook check for ${link._id} failed: ${err.message}`));
    return { handled: true };
  }

  /** The page the customer's browser lands on after paying (shown by payment.routes) */
  async returnInfo(linkId) {
    const link = await this.notify(linkId);
    if (!link) return null;
    let businessPhone = null;
    try {
      const thread = await ChatThread.findById(link.threadId).select('channelId').lean();
      const channel = thread && await require('../../config/prisma').whatsAppChannel.findUnique({ where: { id: thread.channelId } });
      if (channel && require('../channels/channel.kinds').isWhatsAppCloud(channel)) {
        businessPhone = String(channel.displayPhoneNumber || channel.phoneNumber || '').replace(/\D/g, '') || null;
      }
    } catch { /* the page still shows the payment */ }
    return { link: linkView(link), businessPhone };
  }

  // ── Payments page ──
  async list(tenantId, { status, page = 1, limit = 30 } = {}) {
    const filter = { tenantId, status: { $ne: 'creating' } };
    if (status === 'open') filter.status = { $in: OPEN };
    else if (['paid', 'expired', 'canceled', 'refunded'].includes(status)) filter.status = status;
    page = Math.max(1, Number(page) || 1);
    limit = Math.min(100, Math.max(1, Number(limit) || 30));

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [rows, total, paidThisMonth, open] = await Promise.all([
      PaymentLink.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      PaymentLink.countDocuments(filter),
      PaymentLink.aggregate([
        { $match: { tenantId, status: 'paid', paidAt: { $gte: monthStart } } },
        { $group: { _id: '$currency', total: { $sum: '$amount' }, count: { $sum: 1 } } }
      ]),
      PaymentLink.countDocuments({ tenantId, status: { $in: OPEN }, expiresAt: { $gt: now } })
    ]);
    const threads = await ChatThread.find({ _id: { $in: [...new Set(rows.map(r => String(r.threadId)))] } }).select('contactName contactPhone').lean();
    const contacts = new Map(threads.map(t => [String(t._id), t.contactName || t.contactPhone || null]));
    return {
      links: rows.map(r => linkView(r, contacts.get(String(r.threadId)) || null)),
      summary: {
        paidThisMonth: paidThisMonth.map(g => ({ currency: g._id, total: Number(g.total.toFixed(decimalsOf(g._id))), count: g.count })),
        open
      },
      pagination: { total, page, pages: Math.ceil(total / limit) }
    };
  }

  /**
   * The scheduler's pass over unpaid links, for notifications that never came (or a server without a
   * public https address). Young links are asked often, older ones less: every 2 min in the first 2 hours,
   * every 15 min in the first day, then every 2 hours. A link more than a day past its expiry is closed.
   */
  async sweep({ max = 40 } = {}) {
    const now = Date.now();
    const candidates = await PaymentLink.find({
      status: { $in: OPEN },
      createdAt: { $gte: new Date(now - 32 * DAY_MS) },
      $or: [{ checkedAt: null }, { checkedAt: { $lt: new Date(now - 90 * 1000) } }]
    }).sort({ checkedAt: 1 }).limit(300).lean();

    const due = candidates.filter((l) => {
      const age = now - new Date(l.createdAt).getTime();
      const every = age < 2 * 60 * 60 * 1000 ? 2 * 60 * 1000 : age < DAY_MS ? 15 * 60 * 1000 : 2 * 60 * 60 * 1000;
      return !l.checkedAt || now - new Date(l.checkedAt).getTime() >= every - 30 * 1000;
    }).slice(0, max);

    let changed = 0;
    for (const link of due) {
      try {
        const after = await this.check(link);
        if (after.status !== link.status) changed++;
        else if (now > new Date(link.expiresAt).getTime() + DAY_MS) {
          const gw = await PaymentGateway.findOne({ tenantId: link.tenantId }).lean();
          await this._apply(link, { status: 'expired', providerStatus: 'expired' }, gw);
          changed++;
        }
      } catch (err) {
        logger.warn(`[Payments] Scheduled check of ${link._id} failed: ${err.message}`);
      }
    }
    return { checked: due.length, changed };
  }
}

module.exports = new PaymentService();
module.exports.PaymentService = PaymentService;
module.exports.linkMessage = linkMessage;
module.exports.money = money;
module.exports.PROVIDERS = PROVIDERS;
module.exports.CURRENCIES = CURRENCIES;
