// Delivery of webhook events to the endpoints (WebhookEndpoint), through the BullMQ queue
// "webhook-delivery-queue", with a log of every delivery and its attempts (WebhookDelivery).
//
//  - One POST per event and endpoint, JSON body, signed (webhook.signature.js), 10 s timeout. Any 2xx answer
//    counts as delivered; anything else (other status, timeout, refused connection) is retried.
//  - Retries after 1 min, 5 min, 30 min, 2 h, 5 h and 10 h: 7 attempts over about 17.5 hours. The delivery id
//    (X-Wakeel-Delivery) stays the same, so the receiver can skip one it already handled.
//  - An endpoint that failed 20 times in a row and for more than 24 hours is disabled; the dashboard is told
//    (socket event webhook_endpoint_disabled) and shows why on the Developer Tools page. Its waiting
//    deliveries then end as FAILED; the tenant re-enables it from there or with the API.
//
// The queue's worker runs in the process with the background jobs (PROCESS_ROLE all / worker): start().
// Any process can add deliveries (the API, the worker, the QR sessions process).
const crypto = require('crypto');
const axios = require('axios');
const logger = require('../../utils/logger');
const secretBox = require('../../utils/secretBox');
const WebhookEndpoint = require('../../models/mongo/WebhookEndpoint');
const WebhookDelivery = require('../../models/mongo/WebhookDelivery');
const { signatureHeader, SIGNATURE_HEADER } = require('./webhook.signature');
const { validateEndpointUrl, safeLookup } = require('./webhook.url');

const QUEUE_NAME = 'webhook-delivery-queue';
const RETRY_DELAYS_MS = [60e3, 5 * 60e3, 30 * 60e3, 2 * 3600e3, 5 * 3600e3, 10 * 3600e3];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const DISABLE_AFTER_FAILURES = 20;
const DISABLE_AFTER_FAILING_MS = 24 * 3600e3;
const ATTEMPT_LOG_MAX = 10;
const RESPONSE_MAX = 500;
const USER_AGENT = 'Wakeel-Webhooks/1.0';

// Changed by the tests only
const settings = { timeoutMs: 10000 };

/** Wait before the next attempt, once `attemptsMade` attempts failed */
const delayAfter = (attemptsMade) => RETRY_DELAYS_MS[Math.min(Math.max(attemptsMade, 1), RETRY_DELAYS_MS.length) - 1];

const newDeliveryId = () => `dlv_${crypto.randomBytes(12).toString('hex')}`;

let queue = null;
let worker = null;

function getQueue() {
  if (!queue) {
    const { Queue } = require('bullmq');
    const { bullConnection } = require('../../config/redis');
    queue = new Queue(QUEUE_NAME, {
      connection: bullConnection,
      defaultJobOptions: {
        attempts: MAX_ATTEMPTS,
        backoff: { type: 'webhook' },
        removeOnComplete: { count: 1000 },
        removeOnFail: { age: 7 * 24 * 3600, count: 1000 }
      }
    });
  }
  return queue;
}

/** Tests replace the queue with a stand-in */
const setQueue = (q) => { queue = q; };

/**
 * Records one delivery per endpoint for an event and queues them. Returns the delivery ids.
 * When the queue cannot be reached the deliveries are kept as FAILED, so the tenant sees them and can
 * resend them from the log.
 */
async function enqueue(tenantId, endpointIds, event) {
  const docs = endpointIds.map(endpointId => ({
    _id: newDeliveryId(),
    tenantId,
    endpointId: String(endpointId),
    eventId: event.id,
    eventType: event.type,
    payload: event,
    status: 'PENDING'
  }));
  if (!docs.length) return [];
  await WebhookDelivery.insertMany(docs);
  try {
    await getQueue().addBulk(docs.map(d => ({ name: d.eventType, data: { deliveryId: d._id }, opts: { jobId: d._id } })));
  } catch (err) {
    logger.error(`[Webhooks] Could not queue ${event.type} ${event.id}: ${err.message}`);
    await WebhookDelivery.updateMany({ _id: { $in: docs.map(d => d._id) } }, { $set: { status: 'FAILED', lastError: `Could not be queued: ${err.message}`.slice(0, 300) } }).catch(() => {});
  }
  return docs.map(d => d._id);
}

/** The secrets that sign a request: the current one, and the previous one during the 24 h after a rotation */
function secretsOf(endpoint, now = Date.now()) {
  const list = [secretBox.open(endpoint.secret)];
  if (endpoint.previousSecret && endpoint.previousSecretExpiresAt && new Date(endpoint.previousSecretExpiresAt).getTime() > now) {
    try { list.push(secretBox.open(endpoint.previousSecret)); } catch { /* unreadable: sign with the current one only */ }
  }
  return list;
}

/** One HTTP POST: { ok, statusCode, error, response, durationMs } (never throws) */
async function send(endpoint, payload, deliveryId) {
  const body = JSON.stringify(payload);
  const started = Date.now();
  try {
    const url = validateEndpointUrl(endpoint.url);
    const res = await axios.post(url, body, {
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        'X-Wakeel-Event': payload.type,
        'X-Wakeel-Delivery': deliveryId,
        [SIGNATURE_HEADER]: signatureHeader(secretsOf(endpoint), body)
      },
      timeout: settings.timeoutMs,
      maxRedirects: 0,
      proxy: false,
      lookup: safeLookup,
      responseType: 'text',
      transformRequest: [(d) => d],
      transformResponse: [(d) => d],
      maxContentLength: 1024 * 1024,
      validateStatus: () => true
    });
    const ok = res.status >= 200 && res.status < 300;
    return {
      ok,
      statusCode: res.status,
      error: ok ? null : `HTTP ${res.status}`,
      response: res.data === undefined || res.data === null ? null : String(res.data).slice(0, RESPONSE_MAX),
      durationMs: Date.now() - started
    };
  } catch (err) {
    const timedOut = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT' || /timeout/i.test(err.message || '');
    const error = timedOut ? `No answer within ${settings.timeoutMs / 1000} s` : (err.message || 'Request failed');
    return { ok: false, statusCode: null, error: error.slice(0, 300), response: null, durationMs: Date.now() - started };
  }
}

/** Endpoint health after an attempt; disables it after a long run of failures */
async function recordHealth(endpoint, result, now = new Date()) {
  if (result.ok) {
    const stale = !endpoint.lastSuccessAt || now - new Date(endpoint.lastSuccessAt) > 60e3;
    if (endpoint.failureCount || endpoint.failingSince || stale) {
      await WebhookEndpoint.updateOne({ _id: endpoint._id }, { $set: { failureCount: 0, failingSince: null, lastSuccessAt: now } });
    }
    return;
  }
  const updated = await WebhookEndpoint.findOneAndUpdate(
    { _id: endpoint._id },
    { $inc: { failureCount: 1 }, $set: { lastFailureAt: now, lastError: result.error } },
    { returnDocument: 'after' }
  ).lean();
  if (!updated) return;
  if (!updated.failingSince) await WebhookEndpoint.updateOne({ _id: endpoint._id, failingSince: null }, { $set: { failingSince: now } });
  const since = updated.failingSince ? new Date(updated.failingSince) : now;
  if (updated.enabled && updated.failureCount >= DISABLE_AFTER_FAILURES && now - since >= DISABLE_AFTER_FAILING_MS) {
    const reason = `Disabled automatically: ${updated.failureCount} failed attempts in a row since ${since.toISOString()} (last error: ${result.error})`;
    const r = await WebhookEndpoint.updateOne({ _id: endpoint._id, enabled: true }, { $set: { enabled: false, disabledAt: now, disabledReason: reason } });
    if (r.modifiedCount) {
      logger.warn(`[Webhooks] Endpoint ${endpoint._id} of tenant ${endpoint.tenantId} disabled: ${reason}`);
      try {
        require('../../services/socket.service').emitToTenant(endpoint.tenantId, 'webhook_endpoint_disabled', { id: String(endpoint._id), url: endpoint.url, reason });
      } catch { /* the dashboard shows it on the Developer Tools page anyway */ }
    }
  }
}

/**
 * One attempt of a delivery. finalAttempt: no retry follows, so a failure ends it as FAILED.
 * force: send even when it already succeeded (a resend asked from the log).
 * evenIfDisabled: send to a disabled endpoint too (the test button, to check it before turning it back on).
 * Returns the send result, or { ok:false, skipped } when nothing was sent.
 */
async function attempt(deliveryId, { attemptNumber = 1, finalAttempt = false, force = false, evenIfDisabled = false } = {}) {
  const delivery = await WebhookDelivery.findById(deliveryId).lean();
  if (!delivery) return { ok: false, skipped: 'missing' };
  if (delivery.status === 'SUCCEEDED' && !force) return { ok: true, skipped: 'done' };

  const endpoint = await WebhookEndpoint.findOne({ _id: delivery.endpointId, tenantId: delivery.tenantId }).lean();
  if (!endpoint || (!endpoint.enabled && !evenIfDisabled)) {
    const error = endpoint ? 'The endpoint is disabled' : 'The endpoint was removed';
    await WebhookDelivery.updateOne({ _id: deliveryId }, { $set: { status: 'FAILED', lastError: error, nextAttemptAt: null } });
    return { ok: false, skipped: 'endpoint', error };
  }

  const result = await send(endpoint, delivery.payload, deliveryId);
  const now = new Date();
  const status = result.ok ? 'SUCCEEDED' : (finalAttempt ? 'FAILED' : 'RETRYING');
  await WebhookDelivery.updateOne({ _id: deliveryId }, {
    $set: {
      status,
      lastStatusCode: result.statusCode,
      lastError: result.error,
      lastResponse: result.response,
      lastDurationMs: result.durationMs,
      nextAttemptAt: status === 'RETRYING' ? new Date(now.getTime() + delayAfter(attemptNumber)) : null,
      ...(result.ok && { deliveredAt: now })
    },
    $inc: { attempts: 1 },
    $push: { attemptLog: { $each: [{ at: now, statusCode: result.statusCode, error: result.error, durationMs: result.durationMs }], $slice: -ATTEMPT_LOG_MAX } }
  });
  await recordHealth(endpoint, result, now).catch(err => logger.warn(`[Webhooks] Could not record endpoint health: ${err.message}`));
  return result;
}

/** Queue job: one attempt; a failure that may be retried throws, so BullMQ schedules the next one */
async function processJob(job) {
  const attemptNumber = (job.attemptsMade || 0) + 1;
  const finalAttempt = attemptNumber >= (job.opts?.attempts || 1);
  const result = await attempt(job.data.deliveryId, { attemptNumber, finalAttempt });
  if (!result.ok && !result.skipped && !finalAttempt) throw new Error(result.error || 'Delivery failed');
  return { ok: result.ok, statusCode: result.statusCode ?? null };
}

/** Records and sends one event to one endpoint right now, once (test events and resends): { deliveryId, result } */
async function deliverNow(tenantId, endpointId, event, { evenIfDisabled = false } = {}) {
  const deliveryId = newDeliveryId();
  await WebhookDelivery.create({ _id: deliveryId, tenantId, endpointId: String(endpointId), eventId: event.id, eventType: event.type, payload: event });
  const result = await attempt(deliveryId, { finalAttempt: true, evenIfDisabled });
  return { deliveryId, result };
}

/** Sends a logged delivery again, once, whatever its state: the send result */
async function resend(deliveryId) {
  await WebhookDelivery.updateOne({ _id: deliveryId }, { $set: { nextAttemptAt: null } });
  return attempt(deliveryId, { finalAttempt: true, force: true });
}

/** Starts the queue's worker (process with the background jobs) */
function start() {
  if (worker) return worker;
  const { Worker } = require('bullmq');
  const { bullConnection } = require('../../config/redis');
  worker = new Worker(QUEUE_NAME, processJob, {
    connection: bullConnection,
    concurrency: 20,
    settings: { backoffStrategy: (attemptsMade) => delayAfter(attemptsMade) }
  });
  worker.on('failed', (job, err) => logger.warn(`[Webhooks] Delivery ${job?.data?.deliveryId} attempt ${job?.attemptsMade} failed: ${err.message}`));
  worker.on('error', (err) => logger.error(`[Webhooks] Worker error: ${err.message}`));
  return worker;
}

async function stop() {
  const w = worker;
  worker = null;
  if (w) await w.close().catch(() => {});
}

module.exports = {
  QUEUE_NAME,
  RETRY_DELAYS_MS,
  MAX_ATTEMPTS,
  DISABLE_AFTER_FAILURES,
  DISABLE_AFTER_FAILING_MS,
  settings,
  delayAfter,
  enqueue,
  send,
  attempt,
  processJob,
  deliverNow,
  resend,
  recordHealth,
  setQueue,
  start,
  stop
};
