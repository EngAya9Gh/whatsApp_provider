const mongoose = require('mongoose');

// One team member's own tools for Live Chat (memberKey: 'owner' or a sub-user id):
//   meetingLink — their fixed meeting room (Zoom, Google Meet, Teams…) for the "Meeting" quick action
//   google      — their Google account, to create Google Meet meetings in their calendar. Tokens are
//                 encrypted (utils/secretBox); the access token is short-lived and renewed from the refresh token.
const MemberIntegrationSchema = new mongoose.Schema({
  tenantId: { type: String, required: true },
  memberKey: { type: String, required: true },
  meetingLink: { type: String, default: null },
  google: {
    type: {
      email: { type: String, default: null },
      refreshToken: { type: String, required: true },
      accessToken: { type: String, default: null },
      expiresAt: { type: Date, default: null },
      connectedAt: { type: Date, default: Date.now }
    },
    default: undefined
  }
}, {
  timestamps: true,
  collection: 'member_integrations'
});

MemberIntegrationSchema.index({ tenantId: 1, memberKey: 1 }, { unique: true });

module.exports = mongoose.model('MemberIntegration', MemberIntegrationSchema);
