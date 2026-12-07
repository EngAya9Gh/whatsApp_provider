// API channels (apichannel.service): made in the dashboard (Developer tools → API channels), used by the
// business's server with an API key. authMiddleware takes both a dashboard login and an API key (sk_…).
const express = require('express');
const router = express.Router();
const { authMiddleware, requirePermission, requireAnyPermission } = require('../../middleware/auth.middleware');
const requireFeature = require('../../middleware/requireFeature');
const service = require('./apichannel.service');

router.use(authMiddleware);
router.use(requireFeature('LIVE_CHAT'));

const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, error: { message: error.message, code: error.code } });
    next(error);
  }
};
/** Speaking for a customer is for the business's server (an API key) or the account owner, not team members */
const serverOnly = (req, res, next) => (req.isSubUser
  ? res.status(403).json({ success: false, error: { message: 'Use an API key (API Keys page) to send customer messages', code: 'FORBIDDEN' } })
  : next());

// The business's server
router.post('/:id/messages', serverOnly, handle(req => service.receive(req.tenant.id, req.params.id, req.body || {}), 201));
router.get('/:id/messages', serverOnly, handle(req => service.messages(req.tenant.id, req.params.id, req.query || {})));

// Dashboard
router.get('/', requireAnyPermission('can_manage_settings', 'can_view_live_chat'), handle(req => service.list(req.tenant.id)));
router.post('/', requirePermission('can_manage_settings'), handle(req => service.create(req.tenant.id, req.body || {}), 201));
router.put('/:id', requirePermission('can_manage_settings'), handle(req => service.update(req.tenant.id, req.params.id, req.body || {})));
router.delete('/:id', requirePermission('can_manage_settings'), handle(req => service.remove(req.tenant.id, req.params.id)));

module.exports = router;
