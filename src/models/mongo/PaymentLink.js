const mongoose = require('mongoose');

// A payment link sent to a customer from Live Chat: an invoice at the business's gateway (Moyasar / Tap).
//   creating → pending → paid (or expired / canceled; failed = the last attempt failed, the link still works;
//   refunded after a refund at the gateway). Statuses are only ever taken from the gateway's own answer.
const PaymentLinkSchema = new mongoose.Schema({
  tenantId: { type: String, required: true },
  threadId: { type: mongoose.Schema.Types.ObjectId, ref: 'ChatThread', required: true },
  messageId: { type: mongoose.Schema.Types.ObjectId, default: null }, // the chat message that carries it
  provider: { type: String, enum: ['moyasar', 'tap'], required: true },
  providerId: { type: String, default: null }, // the gateway's invoice id
  live: { type: Boolean, default: false },
  url: { type: String, default: null },
  amount: { type: Number, required: true }, // in the currency's main unit (250.5 = 250.50 SAR)
  currency: { type: String, required: true },
  description: { type: String, required: true },
  reference: { type: String, default: null }, // the order number in the business's own system (optional, never shown to the customer)
  lang: { type: String, enum: ['ar', 'en'], default: 'ar' },
  status: {
    type: String,
    enum: ['creating', 'pending', 'failed', 'paid', 'refunded', 'expired', 'canceled'],
    default: 'creating'
  },
  providerStatus: { type: String, default: null },
  createdBy: { type: String, default: null }, // member key ('owner' or a sub-user id)
  createdByName: { type: String, default: null },
  expiresAt: { type: Date, required: true },
  paidAt: { type: Date, default: null },
  checkedAt: { type: Date, default: null },
  receiptSentAt: { type: Date, default: null }
}, {
  timestamps: true,
  collection: 'payment_links'
});

PaymentLinkSchema.index({ provider: 1, providerId: 1 }, { unique: true, partialFilterExpression: { providerId: { $type: 'string' } } });
PaymentLinkSchema.index({ tenantId: 1, createdAt: -1 });
PaymentLinkSchema.index({ status: 1, createdAt: -1 }); // the scheduler's open links

module.exports = mongoose.model('PaymentLink', PaymentLinkSchema);
