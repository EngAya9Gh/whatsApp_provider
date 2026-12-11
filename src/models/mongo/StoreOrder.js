const mongoose = require('mongoose');

// One order of a connected store, kept only as long as its messages need it (modules/stores): what was already
// sent for it (so a status the platform reports twice is answered once), and its cash-on-delivery question.
// Removed 60 days after its last change, and at once when the store removes the app.
const StoreOrderSchema = new mongoose.Schema({
  connectionId: { type: mongoose.Schema.Types.ObjectId, required: true },
  tenantId: { type: String, default: null },
  orderId: { type: String, required: true },
  reference: { type: String, default: null },
  phone: { type: String, default: null },
  customerName: { type: String, default: null },
  status: { type: String, default: null },
  sent: { type: mongoose.Schema.Types.Mixed, default: {} }, // { created: Date, 'status:shipped': Date, cod: Date, review: Date }
  cod: {
    state: { type: String, enum: ['ASKED', 'CONFIRMED', 'CANCELED', null], default: null },
    askedAt: { type: Date, default: null },
    answeredAt: { type: Date, default: null },
    channelId: { type: String, default: null }
  }
}, {
  timestamps: true,
  collection: 'store_orders'
});

StoreOrderSchema.index({ connectionId: 1, orderId: 1 }, { unique: true });
StoreOrderSchema.index({ tenantId: 1, phone: 1, 'cod.state': 1 });
StoreOrderSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 60 * 24 * 3600 });

module.exports = mongoose.model('StoreOrder', StoreOrderSchema);
