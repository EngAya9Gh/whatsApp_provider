const mongoose = require('mongoose');

// A one-time code that links a store to a Wakeel account (modules/stores): made in the Wakeel dashboard,
// typed by the merchant in the app's settings on the store platform. Only its hash is kept; it lasts 30 minutes.
const StoreLinkCodeSchema = new mongoose.Schema({
  tenantId: { type: String, required: true },
  platform: { type: String, required: true },
  codeHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true }
}, {
  timestamps: true,
  collection: 'store_link_codes'
});

StoreLinkCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('StoreLinkCode', StoreLinkCodeSchema);
