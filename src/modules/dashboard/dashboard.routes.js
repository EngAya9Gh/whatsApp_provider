const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../../middleware/auth.middleware');

// The home page: conversations, replies, payments, wallet and the state of the channels (dashboard.overview)
router.get('/overview', authMiddleware, async (req, res, next) => {
  try {
    const member = {
      isOwner: !req.isSubUser,
      perms: req.userPerms || {},
      channelIds: await require('../channels/channel.access').allowedChannelIds(req)
    };
    const { days, from, to } = req.query;
    res.json({ success: true, data: await require('./dashboard.overview').overview(req.tenant.id, { days, from, to, member }) });
  } catch (err) {
    next(err);
  }
});

// "Set up your account" checklist (account owner only; team members never see it)
const ownerOnly = (req, res, next) => (req.subUser ? res.status(403).json({ success: false, message: 'Only the account owner sees the setup checklist' }) : next());
const onboarding = require('./onboarding.service');
router.get('/onboarding', authMiddleware, ownerOnly, async (req, res, next) => {
  try { res.json({ success: true, data: await onboarding.getChecklist(req.tenant.id) }); } catch (err) { next(err); }
});
router.post('/onboarding/dismiss', authMiddleware, ownerOnly, async (req, res, next) => {
  try { res.json({ success: true, data: await onboarding.dismiss(req.tenant.id) }); } catch (err) { next(err); }
});

module.exports = router;
