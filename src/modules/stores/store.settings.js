// What a connected online store (Salla now, Zid next) sends to its customers on WhatsApp, and the checks on
// it. Pure functions, shared by the dashboard API, the event handlers and the tests.
//
// Texts are written by the merchant with slots in braces, filled for each order or cart:
//   {name} customer's first name · {order} order number · {amount} total with currency · {tracking} shipment
//   tracking number · {link} order / checkout / review link · {coupon} discount code · {store} store name
// On a Meta (official) number each text becomes a WhatsApp template (Meta approves it once); on a QR number it
// is sent as it is.

const SLOTS = ['name', 'order', 'amount', 'tracking', 'link', 'coupon', 'store'];
const SLOT_EXAMPLES = { name: 'سارة', order: '1042', amount: '249 ر.س', tracking: 'SA48210937', link: 'https://store.example.com/order/1042', coupon: 'WELCOME10', store: 'متجر العطور' };
const MAX_TEXT = 700;

// Order statuses a message can follow (the platform's own status slugs, standard ones)
const STATUS_KEYS = ['in_progress', 'shipped', 'delivered', 'canceled'];

const DEFAULTS = {
  enabled: true,
  channelId: null, // the number the messages go from: a Meta (official) number, or a QR number
  // The merchant confirms their customers agreed to receive WhatsApp messages (needed for cart reminders and
  // review requests, which are marketing)
  marketingConsent: false,
  orderCreated: { enabled: true, text: 'أهلاً {name} 👋 استلمنا طلبك رقم {order} بقيمة {amount}، وبنبدأ تجهيزه الآن.' },
  statuses: {
    in_progress: { enabled: false, text: 'طلبك رقم {order} قيد التجهيز الآن ⏳' },
    shipped: { enabled: true, text: 'طلبك رقم {order} انشحن 🚚 رقم التتبع: {tracking} ، وتقدر تتابعه من هنا: {link} .' },
    delivered: { enabled: true, text: 'تم توصيل طلبك رقم {order} ✅ نتمنى يعجبك!' },
    canceled: { enabled: false, text: 'تم إلغاء طلبك رقم {order}. لأي استفسار راسلنا هنا.' }
  },
  // Cash on delivery: a message with "Confirm" / "Cancel"; the answer moves the order to these statuses
  cod: {
    enabled: true,
    text: 'أهلاً {name} 👋 طلبك رقم {order} بقيمة {amount} والدفع عند الاستلام. نأكّد الطلب ونشحنه؟',
    confirmStatus: 'in_progress',
    cancelStatus: 'canceled',
    confirmedText: 'شكراً! تم تأكيد طلبك رقم {order} وبنشحنه قريباً 🚚',
    canceledText: 'تم إلغاء طلبك رقم {order}. نتشرف بخدمتك في أي وقت.'
  },
  carts: {
    enabled: false,
    steps: [
      { afterMinutes: 60, text: 'أهلاً {name} 🌷 نسيت منتجات في سلتك بقيمة {amount}. تقدر تكمل طلبك من هنا: {link} .' },
      { afterMinutes: 1440, text: 'سلتك ما زالت محفوظة 🛒 أكمل طلبك قبل نفاد الكمية: {link} .' },
      // A discount code is optional: write {coupon} in the text and the code next to it
      { afterMinutes: 4320, text: 'آخر تذكير 🛒 سلتك ما زالت بانتظارك، أكمل طلبك من هنا: {link} .', coupon: '' }
    ]
  },
  review: { enabled: false, afterHours: 24, text: 'كيف كانت تجربتك مع طلبك رقم {order}؟ يسعدنا تقييمك 🌟 {link} .' }
};

const clone = (v) => JSON.parse(JSON.stringify(v));
const bool = (v, fallback) => (v === undefined ? fallback : v === true);

/** Problems of one text: empty, too long, a slot we do not know */
function textErrors(label, text) {
  const errors = [];
  const t = String(text ?? '').trim();
  if (!t) errors.push(`${label}: write the message`);
  if (t.length > MAX_TEXT) errors.push(`${label}: at most ${MAX_TEXT} characters`);
  for (const [, slot] of t.matchAll(/\{([^{}]*)\}/g)) {
    if (!SLOTS.includes(slot)) errors.push(`${label}: unknown slot {${slot}} (use ${SLOTS.map(s => `{${s}}`).join(' ')})`);
  }
  return errors;
}

function message(label, input = {}, current = {}, errors) {
  const merged = { ...current, ...(input || {}) };
  const out = { enabled: bool(merged.enabled, false), text: String(merged.text ?? '').trim() };
  if (out.enabled || input?.text !== undefined) errors.push(...textErrors(label, out.text));
  return out;
}

const minutes = (v, fallback, min, max) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
};

/**
 * Merges changes into the current settings and checks them.
 * @returns {{ settings: object, errors: string[] }}
 */
function normalizeStoreSettings(input = {}, current = null) {
  const base = clone(current || DEFAULTS);
  const errors = [];
  const settings = {
    enabled: bool(input.enabled, base.enabled !== false),
    channelId: input.channelId !== undefined ? (input.channelId ? String(input.channelId) : null) : base.channelId || null,
    marketingConsent: bool(input.marketingConsent, !!base.marketingConsent),
    orderCreated: message('Order received', input.orderCreated, base.orderCreated, errors),
    statuses: {},
    cod: {},
    carts: {},
    review: {}
  };
  for (const key of STATUS_KEYS) {
    settings.statuses[key] = message(`Status ${key}`, input.statuses?.[key], base.statuses?.[key] || DEFAULTS.statuses[key], errors);
  }

  const cod = { ...base.cod, ...(input.cod || {}) };
  settings.cod = {
    enabled: bool(cod.enabled, false),
    text: String(cod.text ?? '').trim(),
    confirmStatus: String(cod.confirmStatus || DEFAULTS.cod.confirmStatus).slice(0, 60),
    cancelStatus: String(cod.cancelStatus || DEFAULTS.cod.cancelStatus).slice(0, 60),
    confirmedText: String(cod.confirmedText ?? '').trim(),
    canceledText: String(cod.canceledText ?? '').trim()
  };
  if (settings.cod.enabled) {
    errors.push(...textErrors('Cash on delivery', settings.cod.text), ...textErrors('Order confirmed', settings.cod.confirmedText), ...textErrors('Order canceled', settings.cod.canceledText));
  }

  const carts = { ...base.carts, ...(input.carts || {}) };
  const steps = Array.isArray(carts.steps) ? carts.steps.slice(0, 3) : base.carts.steps;
  settings.carts = {
    enabled: bool(carts.enabled, false),
    steps: steps.map((step, i) => ({
      afterMinutes: minutes(step?.afterMinutes, DEFAULTS.carts.steps[i]?.afterMinutes || 60, 30, 7 * 24 * 60),
      text: String(step?.text ?? '').trim(),
      ...(step?.coupon !== undefined && { coupon: String(step.coupon || '').trim().slice(0, 40) })
    }))
  };
  if (settings.carts.enabled) {
    if (!settings.carts.steps.length) errors.push('Cart reminders: add at least one reminder');
    settings.carts.steps.forEach((s, i) => {
      errors.push(...textErrors(`Cart reminder ${i + 1}`, s.text));
      if (s.text.includes('{coupon}') && !s.coupon) errors.push(`Cart reminder ${i + 1}: write the discount code, or remove {coupon}`);
    });
    // Each reminder after the one before it
    for (let i = 1; i < settings.carts.steps.length; i++) {
      if (settings.carts.steps[i].afterMinutes <= settings.carts.steps[i - 1].afterMinutes) errors.push(`Cart reminder ${i + 1}: must come after reminder ${i}`);
    }
  }

  const review = { ...base.review, ...(input.review || {}) };
  settings.review = { enabled: bool(review.enabled, false), afterHours: minutes(review.afterHours, 24, 1, 14 * 24), text: String(review.text ?? '').trim() };
  if (settings.review.enabled) errors.push(...textErrors('Review request', settings.review.text));

  // Cart reminders and review requests are marketing: only for customers who agreed to receive messages
  if ((settings.carts.enabled || settings.review.enabled) && !settings.marketingConsent) {
    errors.push('Cart reminders and review requests need your confirmation that your customers agreed to receive WhatsApp messages');
  }
  return { settings, errors };
}

/** A text with its slots filled; a slot with no value is left empty and the spaces around it tidied */
function fill(text, values = {}) {
  return String(text || '')
    .replace(/\{(\w+)\}/g, (_, slot) => (values[slot] === undefined || values[slot] === null ? '' : String(values[slot])))
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * A text as a WhatsApp template body: slots become {{1}}, {{2}}… in order of appearance (a slot used twice
 * keeps its number). Meta refuses a body that starts or ends with a variable, so a full stop is added then.
 * @returns {{ body: string, slots: string[], example: string[] }}
 */
function toTemplate(text) {
  const slots = [];
  let body = String(text || '').trim().replace(/\{(\w+)\}/g, (_, slot) => {
    if (!slots.includes(slot)) slots.push(slot);
    return `{{${slots.indexOf(slot) + 1}}}`;
  });
  if (/^\{\{\d+\}\}/.test(body)) body = `- ${body}`;
  if (/\{\{\d+\}\}$/.test(body)) body = `${body} .`;
  return { body, slots, example: slots.map(s => SLOT_EXAMPLES[s] || s) };
}

module.exports = { DEFAULTS, SLOTS, STATUS_KEYS, MAX_TEXT, normalizeStoreSettings, fill, toTemplate, textErrors };
