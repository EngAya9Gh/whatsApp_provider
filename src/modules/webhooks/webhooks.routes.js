// /api/v1/webhooks — the signed webhook endpoints of the account (webhook.endpoints.js). The owner only: an
// API key (owner level) or the owner's dashboard. Team members are refused even with the API keys permission,
// because the delivery log holds the messages of every conversation, whatever conversations they may see.
const express = require('express');
const logger = require('../../utils/logger');
const { authMiddleware, ownerOnly } = require('../../middleware/auth.middleware');
const requireFeature = require('../../middleware/requireFeature');
const endpoints = require('./webhook.endpoints');

const router = express.Router();
router.use(authMiddleware);
router.use(ownerOnly);
router.use(requireFeature('API_ACCESS'));

/** Runs a handler; its result is the `data` of the answer ({ data, meta } passes meta along) */
const handle = (fn, okStatus = 200) => async (req, res) => {
  try {
    const out = await fn(req);
    const body = out && out.data !== undefined && out.meta ? { success: true, data: out.data, meta: out.meta } : { success: true, data: out };
    res.status(okStatus).json(body);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) logger.error(`[Webhooks] ${req.method} ${req.originalUrl}: ${err.stack || err.message}`);
    res.status(status).json({
      error: { message: status >= 500 ? 'Something went wrong, please try again' : err.message, ...(err.code && { code: err.code }) },
      ...(err.data && { data: err.data })
    });
  }
};

const tenantOf = (req) => req.tenant.id;
const createdBy = (req) => (req.isApiKey ? 'api' : req.isSubUser ? req.subUser.id : 'owner');

router.get('/', handle(req => endpoints.list(tenantOf(req))));
router.post('/', handle(req => endpoints.create(tenantOf(req), req.body || {}, { via: req.isApiKey ? 'API' : 'DASHBOARD', by: createdBy(req) }), 201));
router.get('/:id', handle(req => endpoints.get(tenantOf(req), req.params.id)));
router.patch('/:id', handle(req => endpoints.update(tenantOf(req), req.params.id, req.body || {})));
router.delete('/:id', handle(req => endpoints.remove(tenantOf(req), req.params.id)));
router.post('/:id/rotate-secret', handle(req => endpoints.rotateSecret(tenantOf(req), req.params.id)));
router.post('/:id/test', handle(req => endpoints.sendTest(tenantOf(req), req.params.id)));
router.get('/:id/deliveries', handle(req => endpoints.deliveries(tenantOf(req), req.params.id, req.query || {})));
router.post('/:id/deliveries/:deliveryId/resend', handle(req => endpoints.resendDelivery(tenantOf(req), req.params.id, req.params.deliveryId)));

module.exports = router;
