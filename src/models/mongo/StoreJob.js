const mongoose = require('mongoose');

// A store message to send later (modules/stores, services/storeScheduler): an abandoned cart's reminders and
// a review request after delivery. One row per message; a cart that became an order cancels its reminders.
const StoreJobSchema = new mongoose.Schema({
  connectionId: { type: mongoose.Schema.Types.ObjectId, required: true },
  kind: { type: String, enum: ['cart', 'review'], required: true },
  key: { type: String, required: true }, // cart id / order id
  step: { type: Number, default: 0 },
  phone: { type: String, default: null },
  runAt: { type: Date, required: true },
  state: { type: String, enum: ['PENDING', 'DONE', 'CANCELED', 'FAILED'], default: 'PENDING' },
  values: { type: mongoose.Schema.Types.Mixed, default: {} }, // the slots of the message ({name}, {link}…)
  result: { type: String, default: null }
}, {
  timestamps: true,
  collection: 'store_jobs'
});

StoreJobSchema.index({ connectionId: 1, kind: 1, key: 1, step: 1 }, { unique: true });
StoreJobSchema.index({ state: 1, runAt: 1 });
StoreJobSchema.index({ connectionId: 1, phone: 1, kind: 1, state: 1 });
StoreJobSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

module.exports = mongoose.model('StoreJob', StoreJobSchema);
