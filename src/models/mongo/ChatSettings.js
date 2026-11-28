const mongoose = require('mongoose');

// Per-tenant live chat settings (one document per tenant)
const ChatSettingsSchema = new mongoose.Schema({
  tenantId: { type: String, required: true, unique: true },
  // IANA timezone used for shifts and working hours
  timezone: { type: String, default: 'Asia/Riyadh' },
  stages: {
    enabled: { type: Boolean, default: false },
    // Empty = applies to all channels
    channelIds: { type: [String], default: [] },
    // Put new conversations into the first MAIN stage automatically
    autoAssignEntry: { type: Boolean, default: true }
  },
  // The business's places (branches, office) the team sends from the Live Chat quick actions
  places: {
    type: [{
      name: { type: String, required: true },
      address: { type: String, default: null },
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true }
    }],
    default: []
  }
}, {
  timestamps: true,
  collection: 'chat_settings'
});

module.exports = mongoose.model('ChatSettings', ChatSettingsSchema);
