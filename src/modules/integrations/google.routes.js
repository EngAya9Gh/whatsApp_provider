// A team member's Google account (Google Meet meetings from Live Chat), see google.service.js.
//   GET    /api/v1/integrations/google                 → { available, connected, email }
//   POST   /api/v1/integrations/google/connect/start   → { url } of Google's page
//   POST   /api/v1/integrations/google/connect/finish  { code, state } (the dashboard's /google-connected page)
//   DELETE /api/v1/integrations/google                 → disconnects and revokes
const express = require('express');
const { authMiddleware, requirePermission, memberKey } = require('../../middleware/auth.middleware');
const requireFeature = require('../../middleware/requireFeature');
const google = require('./google.service');

const router = express.Router();
router.use(authMiddleware, requireFeature('LIVE_CHAT'), requirePermission('can_view_live_chat'));

const handle = (fn) => async (req, res, next) => {
  try {
    const member = memberKey(req);
    if (!member) return res.status(400).json({ error: { message: 'Google is connected by a person, not with an API key' } });
    res.json({ success: true, data: await fn(req, member) });
  } catch (error) {
    if (error?.status) return res.status(error.status).json({ error: { message: error.message, code: error.code } });
    next(error);
  }
};

router.get('/', handle((req, member) => google.status(req.tenant.id, member)));
router.post('/connect/start', handle((req, member) => google.connectUrl(req.tenant.id, member)));
router.post('/connect/finish', handle((req, member) => google.finishConnect(req.tenant.id, member, { code: req.body?.code, state: req.body?.state })));
router.delete('/', handle((req, member) => google.disconnect(req.tenant.id, member)));

module.exports = router;
