// The payment gateways a business can connect, behind one shape:
//   check(key)                    → resolves when the secret key works
//   create(key, link)             → { id, url, status }   (a hosted invoice the customer pays on)
//   fetch(key, id)                → { status, providerStatus, amountMinor, currency, paidAt }
//   cancel(key, id)
// status is ours: pending | failed | paid | refunded | expired | canceled.
//
// Moyasar (docs.moyasar.com/api/invoices): Basic auth with the secret key, amounts in the smallest unit
// (halalas, minimum 100), callback_url = Moyasar POSTs the invoice when it is paid, success_url / back_url =
// where the customer's browser goes.
// Tap (developers.tap.company/reference/create-an-invoice): Bearer secret key, decimal amounts, expiry in
// milliseconds, post.url = Tap POSTs the invoice when it is paid, redirect.url = the customer's browser.
// Neither notification is trusted on its own: payment.service always asks the gateway again by id.
const axios = require('axios');

const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });

// Digits after the decimal point (ISO 4217); everything else has 2
const DECIMALS = { KWD: 3, BHD: 3, OMR: 3, JOD: 3, TND: 3, IQD: 3, LYD: 3, JPY: 0, KRW: 0 };
const decimalsOf = (currency) => DECIMALS[currency] ?? 2;
const toMinor = (amount, currency) => Math.round(Number(amount) * 10 ** decimalsOf(currency));
const fromMinor = (minor, currency) => Number(minor) / 10 ** decimalsOf(currency);

const KEY_PATTERN = /^sk_(test|live)_[A-Za-z0-9]{8,}$/;

/** Gulf and nearby calling codes, longest first, to split a WhatsApp number for Tap's customer.phone */
const CALLING_CODES = ['966', '971', '965', '973', '974', '968', '962', '961', '964', '963', '970', '967', '212', '213', '216', '218', '249', '20', '90', '92', '91', '44', '1'];
function splitPhone(digits) {
  const d = String(digits || '').replace(/\D/g, '');
  const code = CALLING_CODES.find(c => d.startsWith(c) && d.length - c.length >= 7);
  return code ? { country_code: code, number: d.slice(code.length) } : null;
}

function gatewayText(err) {
  const d = err.response?.data;
  if (!d) return err.message;
  if (Array.isArray(d.errors) && d.errors[0]?.description) return d.errors.map(e => e.description).join(', '); // Tap
  if (d.errors && typeof d.errors === 'object') { // Moyasar validation: { field: ['message'] }
    const fields = Object.entries(d.errors).map(([k, v]) => `${k} ${[].concat(v).join(', ')}`).join('; ');
    return fields ? `${d.message || 'Invalid request'}: ${fields}` : (d.message || err.message);
  }
  return d.message || d.error || err.message;
}

/** A gateway failure as an API error the dashboard can show */
function failure(name, err) {
  const status = err.response?.status;
  if (status === 401) return httpError(400, `${name} refused the secret key. Check that you copied the whole secret key (it starts with sk_).`, 'PAYMENT_KEY_INVALID');
  if (status === 405) return httpError(400, `${name}: this account is not activated for live payments yet.`, 'PAYMENT_ACCOUNT_INACTIVE');
  if (status === 404) return httpError(404, `${name} does not know this payment link (it may belong to another key).`, 'PAYMENT_NOT_FOUND');
  if (status && status < 500) return httpError(400, `${name}: ${gatewayText(err)}`, 'PAYMENT_GATEWAY_ERROR');
  return httpError(502, `${name} is not answering right now: ${gatewayText(err)}`, 'PAYMENT_GATEWAY_DOWN');
}

const isHttps = (url) => /^https:\/\//i.test(url || '');

function moyasar(http) {
  const BASE = 'https://api.moyasar.com/v1';
  const auth = (key) => ({ username: key, password: '' });
  const call = async (key, method, path, data) => {
    try {
      return (await http.request({ method, url: `${BASE}${path}`, data, auth: auth(key), timeout: 15000 })).data;
    } catch (err) {
      throw failure('Moyasar', err);
    }
  };
  const STATUS = { initiated: 'pending', on_hold: 'pending', failed: 'failed', paid: 'paid', refunded: 'refunded', expired: 'expired', canceled: 'canceled', voided: 'canceled' };
  return {
    name: 'Moyasar',
    async check(key) {
      await call(key, 'get', '/invoices?page=1');
    },
    async create(key, { amount, currency, description, expiresAt, linkId, notifyUrl, returnUrl }) {
      const minor = toMinor(amount, currency);
      if (minor < 100) throw httpError(400, 'Moyasar accepts payments from 1.00 and up', 'PAYMENT_AMOUNT_TOO_SMALL');
      const body = { amount: minor, currency, description, expired_at: expiresAt.toISOString(), metadata: { wakeel_link: String(linkId) } };
      // Moyasar must reach these from the internet: only a public https address is sent
      if (isHttps(notifyUrl)) body.callback_url = notifyUrl;
      if (isHttps(returnUrl)) Object.assign(body, { success_url: returnUrl, back_url: returnUrl });
      const inv = await call(key, 'post', '/invoices', body);
      return { id: inv.id, url: inv.url, status: STATUS[inv.status] || 'pending' };
    },
    async fetch(key, id) {
      const inv = await call(key, 'get', `/invoices/${encodeURIComponent(id)}`);
      const paidPayment = (inv.payments || []).find(p => p.status === 'paid' || p.status === 'captured');
      return {
        status: STATUS[inv.status] || 'pending',
        providerStatus: inv.status,
        amountMinor: Number(inv.amount),
        currency: String(inv.currency || '').toUpperCase(),
        paidAt: inv.status === 'paid' ? new Date(paidPayment?.updated_at || paidPayment?.created_at || inv.updated_at || Date.now()) : null
      };
    },
    async cancel(key, id) {
      await call(key, 'put', `/invoices/${encodeURIComponent(id)}/cancel`);
    }
  };
}

function tap(http) {
  const BASE = 'https://api.tap.company/v2';
  const call = async (key, method, path, data) => {
    try {
      return (await http.request({ method, url: `${BASE}${path}`, data, headers: { Authorization: `Bearer ${key}` }, timeout: 15000 })).data;
    } catch (err) {
      throw failure('Tap', err);
    }
  };
  const STATUS = { SAVED: 'pending', CREATED: 'pending', PAID: 'paid', EXPIRED: 'expired', CANCELLED: 'canceled', CANCELED: 'canceled' };
  return {
    name: 'Tap',
    async check(key) {
      await call(key, 'post', '/invoices/list', { limit: 1 });
    },
    async create(key, { amount, currency, description, expiresAt, linkId, notifyUrl, returnUrl, customer = {} }) {
      const value = Number(Number(amount).toFixed(decimalsOf(currency)));
      const phone = splitPhone(customer.phone);
      const body = {
        draft: false,
        due: expiresAt.getTime(),
        expiry: expiresAt.getTime(),
        mode: 'PAY',
        description,
        currencies: [currency],
        customer: { first_name: String(customer.name || 'Customer').slice(0, 50), ...(phone ? { phone } : {}) },
        order: { amount: value, currency, items: [{ name: description.slice(0, 100), amount: value, currency, quantity: 1 }] },
        // The customer already has the link in the conversation: Tap sends no SMS / e-mail of its own
        notifications: { channels: ['SMS', 'EMAIL'], dispatch: false },
        charge: { receipt: { email: false, sms: false } },
        reference: { order: String(linkId) },
        metadata: { udf1: String(linkId) }
      };
      if (isHttps(notifyUrl)) body.post = { url: notifyUrl };
      if (isHttps(returnUrl)) body.redirect = { url: returnUrl };
      const inv = await call(key, 'post', '/invoices', body);
      return { id: inv.id, url: inv.url, status: STATUS[inv.status] || 'pending' };
    },
    async fetch(key, id) {
      const inv = await call(key, 'get', `/invoices/${encodeURIComponent(id)}`);
      const track = String(inv.track?.status || '');
      let status = STATUS[inv.status] || 'pending';
      if (status === 'paid' && /REFUNDED/.test(track) && !/PARTIALLY/.test(track)) status = 'refunded';
      const currency = String(inv.currency || inv.order?.currency || '').toUpperCase();
      const amount = inv.amount ?? inv.order?.amount;
      return {
        status,
        providerStatus: track ? `${inv.status}/${track}` : inv.status,
        amountMinor: toMinor(amount, currency),
        currency,
        paidAt: status === 'paid' ? new Date(Number(inv.updated) || Date.now()) : null
      };
    },
    async cancel(key, id) {
      await call(key, 'delete', `/invoices/${encodeURIComponent(id)}`);
    }
  };
}

const gatewaysFor = (http = axios) => ({ moyasar: moyasar(http), tap: tap(http) });

module.exports = { gatewaysFor, KEY_PATTERN, decimalsOf, toMinor, fromMinor, splitPhone, httpError };
