// Salla's webhook payloads → the common shape of modules/stores (store.service). Pure functions.
//   order: { id, reference, statusSlug, statusName, isCod, customer: { name, firstName, phone, email },
//            total: { amount, currency }, tracking: { number, url }, url }
//   cart:  { id, customer: { firstName, phone }, total: { amount, currency }, url, abandonedAt }
const { normalizePhone } = require('../../webchat/webchat.settings');

/** The first value that is set, or null */
const first = (...values) => values.find(v => v !== undefined && v !== null && v !== '') ?? null;

/** Salla gives the mobile and its country code apart (mobile_code "+966", mobile "500000001"), sometimes together */
function phoneOf(person = {}) {
  const mobile = String(first(person.mobile, person.phone, '') || '').replace(/[^\d+]/g, '');
  if (!mobile) return null;
  const code = String(person.mobile_code || person.country_code || '').replace(/[^\d]/g, '');
  const digits = mobile.replace(/^\+/, '');
  if (mobile.startsWith('+') || (code && digits.startsWith(code))) return normalizePhone(digits);
  if (code) return normalizePhone(`${code}${digits.replace(/^0+/, '')}`);
  // A Saudi mobile without its code (5xxxxxxxx)
  if (/^5\d{8}$/.test(digits)) return normalizePhone(`966${digits}`);
  return normalizePhone(digits);
}

function money(amounts = {}, fallback = {}) {
  const total = amounts.total || fallback.total || amounts;
  if (total && typeof total === 'object' && total.amount !== undefined) return { amount: total.amount, currency: total.currency || fallback.currency || 'SAR' };
  if (typeof total === 'number' || typeof total === 'string') return { amount: total, currency: fallback.currency || 'SAR' };
  return null;
}

/** Cash on delivery, whatever Salla calls it in this payload */
const isCodMethod = (method) => /^(cod|cash_on_delivery|cash)$/i.test(String(method || '').trim());

function order(data = {}) {
  const c = data.customer || {};
  const status = data.status || {};
  // The status the store shows (a custom status keeps its parent's slug)
  const slug = first(status.slug, status.customized?.slug, typeof status === 'string' ? status : null);
  const shipment = (Array.isArray(data.shipments) && data.shipments[0]) || data.shipment || data.shipping?.shipment || {};
  const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || c.name || null;
  return {
    id: data.id !== undefined ? String(data.id) : null,
    reference: first(data.reference_id, data.reference, data.id) !== null ? String(first(data.reference_id, data.reference, data.id)) : null,
    statusSlug: slug ? String(slug) : null,
    statusName: first(status.customized?.name, status.name, null),
    isCod: isCodMethod(data.payment_method) || isCodMethod(data.payment?.method),
    customer: { name, firstName: c.first_name || (name ? name.split(' ')[0] : null), phone: phoneOf(c), email: c.email || null },
    total: money(data.amounts, { total: data.total, currency: data.currency }),
    tracking: { number: first(shipment.tracking_number, shipment.shipping_number, data.tracking_number, null), url: first(shipment.tracking_link, shipment.tracking_url, data.tracking_link, null) },
    url: first(data.urls?.customer, data.url, null)
  };
}

function cart(data = {}) {
  const c = data.customer || {};
  const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || c.name || null;
  const age = Number(data.age_in_minutes);
  return {
    id: data.id !== undefined ? String(data.id) : null,
    customer: { firstName: c.first_name || (name ? name.split(' ')[0] : null), phone: phoneOf(c) },
    total: money(data.total && typeof data.total === 'object' ? { total: data.total } : {}, { total: data.total, currency: data.currency }),
    url: first(data.checkout_url, data.urls?.checkout, data.url, null),
    abandonedAt: Number.isFinite(age) && age > 0 ? new Date(Date.now() - age * 60e3) : (data.updated_at?.date || data.updated_at || data.created_at?.date || data.created_at || null)
  };
}

module.exports = { order, cart, phoneOf, isCodMethod };
