const mongoose = require('mongoose');

// One event sent to one webhook endpoint, with its attempts (modules/webhooks/webhook.delivery.js). The id
// ("dlv_…") is sent as the X-Wakeel-Delivery header and stays the same on every retry, so the receiver can
// ignore a delivery it already handled. Kept 30 days, then MongoDB removes it (TTL index).
const RETENTION_DAYS = 30;

const AttemptSchema = new mongoose.Schema({
  at: { type: Date, required: true },
  statusCode: { type: Number, default: null }, // null: no HTTP answer (timeout, refused, DNS…)
  error: { type: String, default: null },
  durationMs: { type: Number, default: null }
}, { _id: false });

const WebhookDeliverySchema = new mongoose.Schema({
  _id: { type: String, required: true },
  tenantId: { type: String, required: true },
  endpointId: { type: String, required: true },
  eventId: { type: String, required: true },
  eventType: { type: String, required: true },
  payload: { type: mongoose.Schema.Types.Mixed, required: true },
  // PENDING (waiting for its first attempt), RETRYING (failed, another attempt is scheduled),
  // SUCCEEDED (the endpoint answered 2xx), FAILED (no attempt left, or the endpoint was disabled or removed)
  status: { type: String, enum: ['PENDING', 'RETRYING', 'SUCCEEDED', 'FAILED'], default: 'PENDING' },
  attempts: { type: Number, default: 0 },
  lastStatusCode: { type: Number, default: null },
  lastError: { type: String, default: null },
  lastResponse: { type: String, default: null }, // start of the endpoint's answer
  lastDurationMs: { type: Number, default: null },
  attemptLog: { type: [AttemptSchema], default: [] }, // the latest attempts, newest last
  nextAttemptAt: { type: Date, default: null },
  deliveredAt: { type: Date, default: null }
}, {
  timestamps: true,
  collection: 'webhook_deliveries'
});

WebhookDeliverySchema.index({ tenantId: 1, endpointId: 1, createdAt: -1 });
WebhookDeliverySchema.index({ createdAt: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 3600 });

module.exports = mongoose.model('WebhookDelivery', WebhookDeliverySchema);
module.exports.RETENTION_DAYS = RETENTION_DAYS;
