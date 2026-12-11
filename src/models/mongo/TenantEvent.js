const mongoose = require('mongoose');

// What happened on one company's account, for the admin (admin dashboard → the company → «السجل», and the
// errors of every company on «السجلات»): a QR number that lost its connection and why, a logout from the phone,
// a ban, a link started or removed… Written by modules/events/tenant.events.js, never by hand.
//
// One row per event. The same event again soon after (same key, within COLLAPSE_MS of the row's last time)
// adds to the row's count instead of a new row, so a number dropping every minute is one row "×40", not 40.
// Each row carries its own expiry (expireAt): MongoDB removes it then (TTL index), and changing
// TENANT_EVENTS_DAYS applies to new rows with no index to rebuild.
const TenantEventSchema = new mongoose.Schema({
  tenantId: { type: String, required: true },
  level: { type: String, enum: ['info', 'warn', 'error'], default: 'info' },
  // qr | meta | campaign | webhook | billing | account | admin | system
  category: { type: String, required: true },
  // e.g. qr.disconnected, qr.logged_out, qr.banned (the list: modules/events/tenant.events.js TYPES)
  type: { type: String, required: true },
  channelId: { type: String, default: null },
  message: { type: String, required: true }, // Arabic, written for the admin
  data: { type: mongoose.Schema.Types.Mixed, default: null }, // details (code, reason, attempt…); secrets removed
  actor: { type: String, default: null }, // who did it: owner, employee:<name>, api_key, admin:<email>; null = the system
  key: { type: String, required: true }, // the same key soon after: the same row, count + 1
  count: { type: Number, default: 1 },
  firstAt: { type: Date, required: true },
  lastAt: { type: Date, required: true },
  expireAt: { type: Date, required: true }
}, {
  collection: 'tenant_events',
  versionKey: false
});

// _id last: the pages of a log (cursor = lastAt + _id) come straight from the index, with no sort in memory
TenantEventSchema.index({ tenantId: 1, lastAt: -1, _id: -1 }); // one company's log, newest first
TenantEventSchema.index({ level: 1, lastAt: -1, _id: -1 }); // the errors of every company
TenantEventSchema.index({ key: 1, lastAt: -1 }); // "the same event soon after?"
TenantEventSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('TenantEvent', TenantEventSchema);
