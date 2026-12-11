const mongoose = require('mongoose');

// An online store (Salla now, Zid next) that installed the Wakeel app (modules/stores). Made when the platform
// hands us the store's keys; tenantId is set once the merchant links it to their Wakeel account with a code.
//   tokens      — access / refresh token, encrypted (utils/secretBox). Salla's refresh token works once: it is
//                 replaced on every renewal, under a lock.
//   settings    — what is sent to the store's customers (stores/store.settings)
//   templates   — the WhatsApp templates made for those texts on a Meta number: { key: { name, hash, status } }
//   activity    — the last 50 things that happened (order message sent, skipped and why…), for the dashboard
const StoreConnectionSchema = new mongoose.Schema({
  platform: { type: String, required: true, enum: ['salla', 'zid'] },
  merchantId: { type: String, required: true },
  tenantId: { type: String, default: null, index: true },
  status: { type: String, enum: ['ACTIVE', 'REAUTH', 'REMOVED'], default: 'ACTIVE' },
  store: {
    name: { type: String, default: null },
    domain: { type: String, default: null },
    ownerName: { type: String, default: null },
    ownerEmail: { type: String, default: null },
    ownerMobile: { type: String, default: null }
  },
  tokens: {
    access: { type: String, default: null },
    refresh: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    scope: { type: String, default: null }
  },
  subscription: {
    plan: { type: String, default: null },
    state: { type: String, default: null }, // trial | active | expired | canceled
    endsAt: { type: Date, default: null },
    updatedAt: { type: Date, default: null }
  },
  settings: { type: mongoose.Schema.Types.Mixed, default: null },
  templates: { type: mongoose.Schema.Types.Mixed, default: {} },
  activity: { type: [mongoose.Schema.Types.Mixed], default: [] },
  installedAt: { type: Date, default: Date.now },
  linkedAt: { type: Date, default: null },
  removedAt: { type: Date, default: null }
}, {
  timestamps: true,
  collection: 'store_connections'
});

StoreConnectionSchema.index({ platform: 1, merchantId: 1 }, { unique: true });

module.exports = mongoose.model('StoreConnection', StoreConnectionSchema);
