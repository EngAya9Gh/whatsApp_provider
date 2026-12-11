// Salla's Merchant API for one connected store (modules/stores): the access token (renewed from the refresh
// token, which Salla accepts once: the renewal runs under a lock and saves the new pair before anything else),
// the store owner's details, the store's order statuses, and changing an order's status (cash-on-delivery answer).
//
// Server settings (.env), from the app's page on portal.salla.partners:
//   SALLA_CLIENT_ID, SALLA_CLIENT_SECRET — "مفاتيح التطبيقات"
//   SALLA_WEBHOOK_SECRET                 — "مفتاح التنبيهات السري" (salla.webhook.js)
const axios = require('axios');
const logger = require('../../../utils/logger');
const secretBox = require('../../../utils/secretBox');
const { withLock } = require('../../../utils/keyLock');
const StoreConnection = require('../../../models/mongo/StoreConnection');

const ACCOUNTS_URL = () => (process.env.SALLA_ACCOUNTS_URL || 'https://accounts.salla.sa').replace(/\/+$/, '');
const API_URL = () => (process.env.SALLA_API_URL || 'https://api.salla.dev/admin/v2').replace(/\/+$/, '');
const RENEW_BEFORE_MS = 24 * 3600e3; // Salla's access token lasts 14 days: renewed in its last day
const TIMEOUT_MS = 15000;

const open = (box) => { try { return box ? secretBox.open(box) : null; } catch (e) { return null; } };
const fail = (message, extra = {}) => Object.assign(new Error(message), extra);
const sallaError = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || err?.response?.data?.error_description || err?.message || 'Salla did not answer';

/** Seconds from now or a date (Salla sends `expires` as a unix time) → Date */
function expiryOf(expires, expiresIn) {
  if (expiresIn) return new Date(Date.now() + Number(expiresIn) * 1000);
  if (!expires) return null;
  const n = Number(expires);
  // A unix time (seconds or ms); a small number is a duration in seconds (Salla's renewal answers differ)
  if (Number.isFinite(n)) return new Date(n > 1e12 ? n : n > 1e9 ? n * 1000 : Date.now() + n * 1000);
  const d = new Date(expires);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Renews the store's tokens now. Called under the store's lock only. */
async function renew(connection) {
  const refresh = open(connection.tokens?.refresh);
  if (!refresh) throw fail('This store has no refresh token: reinstall the app in Salla', { status: 409, code: 'REAUTH' });
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refresh,
    client_id: process.env.SALLA_CLIENT_ID || '',
    client_secret: process.env.SALLA_CLIENT_SECRET || ''
  });
  let res;
  try {
    res = await axios.post(`${ACCOUNTS_URL()}/oauth2/token`, body.toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: TIMEOUT_MS });
  } catch (err) {
    const status = err?.response?.status;
    // A refresh token Salla no longer accepts: the merchant must authorize the app again (reinstall)
    if (status === 400 || status === 401) {
      await StoreConnection.updateOne({ _id: connection._id }, { $set: { status: 'REAUTH' } });
      throw fail(`Salla refused the renewal: ${sallaError(err)}`, { status: 409, code: 'REAUTH' });
    }
    throw fail(`Salla renewal failed: ${sallaError(err)}`, { status: 503 });
  }
  const d = res.data?.data || res.data || {};
  if (!d.access_token) throw fail('Salla answered the renewal without a token', { status: 503 });
  const tokens = {
    'tokens.access': secretBox.seal(d.access_token),
    'tokens.refresh': d.refresh_token ? secretBox.seal(d.refresh_token) : connection.tokens.refresh,
    'tokens.expiresAt': expiryOf(d.expires, d.expires_in),
    status: 'ACTIVE'
  };
  // Saved before use: the old refresh token is void now
  await StoreConnection.updateOne({ _id: connection._id }, { $set: tokens });
  return d.access_token;
}

/** A valid access token for the store (renewed first when it ends within a day) */
async function accessToken(connection, { force = false } = {}) {
  return withLock(`store-token:${connection._id}`, async () => {
    // Read again inside the lock: another call may have just renewed it
    const fresh = await StoreConnection.findById(connection._id).lean();
    if (!fresh || fresh.status === 'REMOVED') throw fail('The app was removed from this store', { status: 409, code: 'REMOVED' });
    const expiresAt = fresh.tokens?.expiresAt ? new Date(fresh.tokens.expiresAt).getTime() : 0;
    const current = open(fresh.tokens?.access);
    if (!force && current && (!expiresAt || expiresAt - Date.now() > RENEW_BEFORE_MS)) return current;
    return renew(fresh);
  }, { ttlMs: 30000, waitMs: 25000 });
}

/** One call to the Merchant API; a 401 renews the token once and tries again */
async function call(connection, method, path, data) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await accessToken(connection, { force: attempt === 1 });
    try {
      const res = await axios({ method, url: `${API_URL()}${path}`, data, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, timeout: TIMEOUT_MS });
      return res.data;
    } catch (err) {
      if (err?.response?.status === 401 && attempt === 0) continue;
      throw fail(`Salla ${method.toUpperCase()} ${path}: ${sallaError(err)}`, { status: err?.response?.status || 503 });
    }
  }
  return null;
}

/** The store and its owner (accounts.salla.sa user info), for the dashboard */
async function storeInfo(connection) {
  const token = await accessToken(connection);
  const res = await axios.get(`${ACCOUNTS_URL()}/oauth2/user/info`, { headers: { Authorization: `Bearer ${token}` }, timeout: TIMEOUT_MS });
  const d = res.data?.data || res.data || {};
  const m = d.merchant || {};
  return { name: m.name || null, domain: m.domain || null, ownerName: d.name || null, ownerEmail: d.email || null, ownerMobile: d.mobile || null };
}

/**
 * The store's order statuses: [{ value, label, slug }]. A standard status is moved to by its slug (the same
 * in every store); a custom one (type custom, ids differ per store) by its id.
 */
async function listStatuses(connection) {
  const res = await call(connection, 'get', '/orders/statuses');
  const rows = Array.isArray(res?.data) ? res.data : [];
  return rows
    .filter(s => s.is_active !== false)
    .map(s => ({
      value: s.type === 'custom' || !s.slug ? String(s.id) : String(s.slug),
      label: s.parent?.name ? `${s.parent.name} ← ${s.name}` : (s.name || s.slug || String(s.id)),
      slug: s.slug || null
    }));
}

/**
 * Moves an order to a status: a status id from listStatuses, or a standard slug (in_progress, canceled…).
 */
async function updateOrderStatus(connection, orderId, status) {
  const body = /^\d+$/.test(String(status)) ? { status_id: Number(status) } : { slug: String(status) };
  const res = await call(connection, 'post', `/orders/${encodeURIComponent(orderId)}/status`, body);
  logger.info(`[Salla] ${connection.merchantId} order ${orderId} → ${status}`);
  return res;
}

module.exports = { accessToken, storeInfo, listStatuses, updateOrderStatus, expiryOf, renew, call };
