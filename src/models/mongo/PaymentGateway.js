const mongoose = require('mongoose');

// The business's own payment gateway account (Moyasar or Tap), used for the payment links the team sends
// from Live Chat. The money goes straight to the business's account at the gateway; Wakeel only creates
// the links and reads whether they were paid. The secret key is encrypted (utils/secretBox) and never
// sent back to the dashboard.
const PaymentGatewaySchema = new mongoose.Schema({
  tenantId: { type: String, required: true, unique: true },
  provider: { type: String, enum: ['moyasar', 'tap'], required: true },
  secretKey: { type: String, required: true },
  keyHint: { type: String, default: null }, // e.g. sk_live_••••a1b2, to recognise the key
  live: { type: Boolean, default: false }, // sk_live_ key: real payments; sk_test_: the gateway's test mode
  currency: { type: String, default: 'SAR' },
  // When a link is paid, the customer gets a short "payment received" message in the conversation
  autoReceipt: { type: Boolean, default: true },
  connectedBy: { type: String, default: null }, // member key
  connectedAt: { type: Date, default: Date.now }
}, {
  timestamps: true,
  collection: 'payment_gateways'
});

module.exports = mongoose.model('PaymentGateway', PaymentGatewaySchema);
