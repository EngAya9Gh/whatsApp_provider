// Dashboard API of the connected online stores (modules/stores): the stores of the account, the link code,
// what each store sends to its customers, and leaving a store.
const express = require('express');
const router = express.Router();
const { authMiddleware, requirePermission, requireAnyPermission } = require('../../middleware/auth.middleware');
const service = require('./store.service');

router.use(authMiddleware);

const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, error: { message: error.message, code: error.code } });
    next(error);
  }
};

router.get('/', requireAnyPermission('can_manage_settings', 'can_view_live_chat'), handle(req => service.list(req.tenant.id)));
router.post('/link-code', requirePermission('can_manage_settings'), handle(req => service.createLinkCode(req.tenant.id, String(req.body?.platform || 'salla')), 201));
router.put('/:id/settings', requirePermission('can_manage_settings'), handle(req => service.updateSettings(req.tenant.id, req.params.id, req.body || {})));
router.get('/:id/statuses', requirePermission('can_manage_settings'), handle(req => service.statuses(req.tenant.id, req.params.id)));
router.delete('/:id', requirePermission('can_manage_settings'), handle(req => service.unlink(req.tenant.id, req.params.id)));

module.exports = router;
