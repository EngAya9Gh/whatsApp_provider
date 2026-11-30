const mongoose = require('mongoose');

// A URL of the tenant's own system (or of a partner the tenant connected, e.g. an AI agent platform) that
// receives Wakeel's signed events: message.received, conversation.assigned… (modules/webhooks). Registered
// from Developer Tools or with an API key (POST /api/v1/webhooks). Separate from the older CRM webhook
// (tenants.webhook_url), which keeps its own format.
//
// The signing secret is shown once, when the endpoint is created or the secret is rotated, and kept
// encrypted (utils/secretBox). After a rotation the previous secret also signs for 24 hours, so the
// receiver can switch without missing events.
const WebhookEndpointSchema = new mongoose.Schema({
  tenantId: { type: String, required: true, index: true },
  url: { type: String, required: true },
  description: { type: String, default: '' },
  // Event types it receives; ['*'] = all of them
  events: { type: [String], default: ['*'] },
  secret: { type: String, required: true },
  secretHint: { type: String, default: null }, // last characters, to recognise the secret
  previousSecret: { type: String, default: null },
  previousSecretExpiresAt: { type: Date, default: null },

  // Turned off by the tenant, or by Wakeel after failing for a long time (disabledReason says which)
  enabled: { type: Boolean, default: true },
  disabledAt: { type: Date, default: null },
  disabledReason: { type: String, default: null },

  // Health: failed attempts in a row since the last success, and since when
  failureCount: { type: Number, default: 0 },
  failingSince: { type: Date, default: null },
  lastSuccessAt: { type: Date, default: null },
  lastFailureAt: { type: Date, default: null },
  lastError: { type: String, default: null },

  createdVia: { type: String, enum: ['DASHBOARD', 'API'], default: 'DASHBOARD' },
  createdBy: { type: String, default: null } // member key ('owner' or a sub-user id), or 'api'
}, {
  timestamps: true,
  collection: 'webhook_endpoints'
});

module.exports = mongoose.model('WebhookEndpoint', WebhookEndpointSchema);
