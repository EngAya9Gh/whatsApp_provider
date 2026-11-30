// The tenant's webhook endpoints: register, change, turn off / on, rotate the secret, send a test event,
// read the delivery log and resend a delivery. Used by the dashboard (Developer Tools) and by API keys
// (POST /api/v1/webhooks…), so a partner's own "connect" button can register itself.
const mongoose = require('mongoose');
const secretBox = require('../../utils/secretBox');
const WebhookEndpoint = require('../../models/mongo/WebhookEndpoint');
const WebhookDelivery = require('../../models/mongo/WebhookDelivery');
const { EVENT_TYPES, TEST_EVENT, buildEvent } = require('./webhook.events');
const { generateSecret } = require('./webhook.signature');
const { validateEndpointUrl } = require('./webhook.url');
const delivery = require('./webhook.delivery');

const MAX_ENDPOINTS = 10;
const ROTATION_GRACE_MS = 24 * 3600e3;
const DESCRIPTION_MAX = 200;
const DELIVERY_STATUSES = ['PENDING', 'RETRYING', 'SUCCEEDED', 'FAILED'];

const fail = (status, message, code, data) => Object.assign(new Error(message), { status, ...(code && { code }), ...(data && { data }) });

function normalizeEvents(value) {
  if (value === undefined || value === null) return ['*'];
  if (!Array.isArray(value) || !value.length) throw fail(400, 'events must be a non-empty list of event types, or ["*"] for all', 'INVALID_EVENTS');
  const list = [...new Set(value.map(v => String(v).trim()))];
  if (list.includes('*')) return ['*'];
  const unknown = list.filter(e => !EVENT_TYPES.includes(e));
  if (unknown.length) throw fail(400, `Unknown event type: ${unknown.join(', ')}. Known types: ${EVENT_TYPES.join(', ')}`, 'INVALID_EVENTS');
  return list;
}

const cleanDescription = (v) => String(v ?? '').trim().slice(0, DESCRIPTION_MAX);
const hintOf = (secret) => `${secret.slice(0, 5)}…${secret.slice(-4)}`;
const iso = (d) => (d ? new Date(d).toISOString() : null);

/** The endpoint as the API shows it (never the secret) */
function view(e) {
  return {
    id: String(e._id),
    url: e.url,
    description: e.description || '',
    events: e.events,
    enabled: !!e.enabled,
    secretHint: e.secretHint || null,
    disabledAt: iso(e.disabledAt),
    disabledReason: e.disabledReason || null,
    failureCount: e.failureCount || 0,
    failingSince: iso(e.failingSince),
    lastSuccessAt: iso(e.lastSuccessAt),
    lastFailureAt: iso(e.lastFailureAt),
    lastError: e.lastError || null,
    createdVia: e.createdVia || 'DASHBOARD',
    createdAt: iso(e.createdAt),
    updatedAt: iso(e.updatedAt)
  };
}

function deliveryView(d) {
  return {
    id: d._id,
    eventId: d.eventId,
    eventType: d.eventType,
    status: d.status,
    attempts: d.attempts || 0,
    lastStatusCode: d.lastStatusCode ?? null,
    lastError: d.lastError || null,
    lastResponse: d.lastResponse ?? null,
    lastDurationMs: d.lastDurationMs ?? null,
    nextAttemptAt: iso(d.nextAttemptAt),
    deliveredAt: iso(d.deliveredAt),
    attemptLog: (d.attemptLog || []).map(a => ({ at: iso(a.at), statusCode: a.statusCode ?? null, error: a.error || null, durationMs: a.durationMs ?? null })),
    createdAt: iso(d.createdAt),
    payload: d.payload
  };
}

async function findOwn(tenantId, id) {
  if (!mongoose.Types.ObjectId.isValid(String(id))) throw fail(404, 'Webhook endpoint not found');
  const endpoint = await WebhookEndpoint.findOne({ _id: id, tenantId });
  if (!endpoint) throw fail(404, 'Webhook endpoint not found');
  return endpoint;
}

async function assertUniqueUrl(tenantId, url, exceptId = null) {
  const same = await WebhookEndpoint.findOne({ tenantId, url, ...(exceptId && { _id: { $ne: exceptId } }) }).select('_id').lean();
  if (same) throw fail(409, 'This URL is already registered. Change or delete the existing endpoint, or rotate its secret.', 'ENDPOINT_EXISTS', { id: String(same._id) });
}

async function list(tenantId) {
  const rows = await WebhookEndpoint.find({ tenantId }).sort({ createdAt: 1 }).lean();
  return rows.map(view);
}

async function get(tenantId, id) {
  return view(await findOwn(tenantId, id));
}

/** New endpoint; the answer carries `secret`, shown this once */
async function create(tenantId, body = {}, { via = 'DASHBOARD', by = null } = {}) {
  const url = validateEndpointUrl(body.url);
  const events = normalizeEvents(body.events);
  if (await WebhookEndpoint.countDocuments({ tenantId }) >= MAX_ENDPOINTS) {
    throw fail(400, `An account can have up to ${MAX_ENDPOINTS} webhook endpoints`, 'TOO_MANY_ENDPOINTS');
  }
  await assertUniqueUrl(tenantId, url);
  const secret = generateSecret();
  const endpoint = await WebhookEndpoint.create({
    tenantId,
    url,
    events,
    description: cleanDescription(body.description),
    secret: secretBox.seal(secret),
    secretHint: hintOf(secret),
    enabled: body.enabled === false ? false : true,
    ...(body.enabled === false && { disabledAt: new Date(), disabledReason: 'Turned off by the account' }),
    createdVia: via,
    createdBy: by
  });
  return { ...view(endpoint.toObject()), secret };
}

/** url, events, description, enabled (true turns a disabled endpoint back on and clears its failures) */
async function update(tenantId, id, body = {}) {
  const endpoint = await findOwn(tenantId, id);
  if (body.url !== undefined) {
    const url = validateEndpointUrl(body.url);
    await assertUniqueUrl(tenantId, url, endpoint._id);
    endpoint.url = url;
  }
  if (body.events !== undefined) endpoint.events = normalizeEvents(body.events);
  if (body.description !== undefined) endpoint.description = cleanDescription(body.description);
  if (body.enabled !== undefined) {
    const on = body.enabled === true || body.enabled === 'true';
    if (on && !endpoint.enabled) {
      Object.assign(endpoint, { enabled: true, disabledAt: null, disabledReason: null, failureCount: 0, failingSince: null });
    } else if (!on && endpoint.enabled) {
      Object.assign(endpoint, { enabled: false, disabledAt: new Date(), disabledReason: 'Turned off by the account' });
    }
  }
  await endpoint.save();
  return view(endpoint.toObject());
}

/** Removes the endpoint and its delivery log; deliveries still queued are dropped */
async function remove(tenantId, id) {
  const endpoint = await findOwn(tenantId, id);
  await WebhookEndpoint.deleteOne({ _id: endpoint._id });
  await WebhookDelivery.deleteMany({ tenantId, endpointId: String(endpoint._id) });
  return { id: String(endpoint._id), deleted: true };
}

/** New secret (shown once); the previous one keeps signing next to it for 24 hours */
async function rotateSecret(tenantId, id) {
  const endpoint = await findOwn(tenantId, id);
  const secret = generateSecret();
  const previousSecretExpiresAt = new Date(Date.now() + ROTATION_GRACE_MS);
  endpoint.previousSecret = endpoint.secret;
  endpoint.previousSecretExpiresAt = previousSecretExpiresAt;
  endpoint.secret = secretBox.seal(secret);
  endpoint.secretHint = hintOf(secret);
  await endpoint.save();
  return { ...view(endpoint.toObject()), secret, previousSecretExpiresAt: previousSecretExpiresAt.toISOString() };
}

const resultView = (deliveryId, r) => ({
  deliveryId,
  ok: !!r.ok,
  statusCode: r.statusCode ?? null,
  error: r.error || null,
  durationMs: r.durationMs ?? null,
  response: r.response ?? null
});

/** Sends a webhook.test event now (also to a disabled endpoint, to check it before turning it back on) */
async function sendTest(tenantId, id) {
  const endpoint = await findOwn(tenantId, id);
  const event = buildEvent(tenantId, TEST_EVENT, {
    endpoint_id: String(endpoint._id),
    message: 'This is a test event from Wakeel. Answer with any 2xx status to confirm it arrived.'
  });
  const { deliveryId, result } = await delivery.deliverNow(tenantId, endpoint._id, event, { evenIfDisabled: true });
  return resultView(deliveryId, result);
}

async function deliveries(tenantId, id, { status, page = 1, limit = 20 } = {}) {
  const endpoint = await findOwn(tenantId, id);
  const where = { tenantId, endpointId: String(endpoint._id) };
  if (status) {
    const wanted = String(status).toUpperCase().split(',').filter(s => DELIVERY_STATUSES.includes(s));
    if (wanted.length) where.status = { $in: wanted };
  }
  const size = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const pageNo = Math.max(parseInt(page, 10) || 1, 1);
  const [rows, total] = await Promise.all([
    WebhookDelivery.find(where).sort({ createdAt: -1 }).skip((pageNo - 1) * size).limit(size).lean(),
    WebhookDelivery.countDocuments(where)
  ]);
  return { data: rows.map(deliveryView), meta: { total, page: pageNo, pages: Math.max(Math.ceil(total / size), 1) } };
}

/** Sends a logged delivery again, now, once */
async function resendDelivery(tenantId, id, deliveryId) {
  const endpoint = await findOwn(tenantId, id);
  const found = await WebhookDelivery.findOne({ _id: String(deliveryId), tenantId, endpointId: String(endpoint._id) }).select('_id').lean();
  if (!found) throw fail(404, 'Delivery not found');
  if (!endpoint.enabled) throw fail(409, 'This endpoint is disabled. Turn it back on first.', 'ENDPOINT_DISABLED');
  const result = await delivery.resend(found._id);
  return resultView(found._id, result);
}

module.exports = { MAX_ENDPOINTS, ROTATION_GRACE_MS, normalizeEvents, view, list, get, create, update, remove, rotateSecret, sendTest, deliveries, resendDelivery };
