const express = require('express');
const whatsappController = require('./whatsapp.controller');
const numbersController = require('./qr.numbers.controller');
const { authMiddleware, requirePermission, requireAnyPermission } = require('../../middleware/auth.middleware');
const requireFeature = require('../../middleware/requireFeature');
const { channelGuard } = require('../channels/channel.access');

const router = express.Router();

// Dashboard protected routes
router.use(authMiddleware);

// Linking a number by QR needs a QR feature on the account. Disconnecting stays open so an account whose QR
// access was switched off can still unlink its phone; status is read-only.
const qrEnabled = requireFeature.any(requireFeature.QR_FEATURES, 'QR Connection');
const canReadGroups = requireAnyPermission('can_manage_settings', 'can_send_message', 'can_view_campaigns');

// The company's numbers linked by QR (qr.numbers.js). Who may link, scan and unlink which number is checked
// in the controller: managers every number, an employee with can_link_own_number their own.
router.get('/numbers', numbersController.list);
router.post('/numbers', qrEnabled, numbersController.add);
router.put('/numbers/:channelId', requirePermission('can_manage_settings'), numbersController.update);
router.delete('/numbers/:channelId', requirePermission('can_manage_settings'), numbersController.remove);
router.post('/numbers/:channelId/connect', qrEnabled, numbersController.connect);
router.post('/numbers/:channelId/disconnect', numbersController.disconnect);
router.get('/numbers/:channelId/qr', qrEnabled, numbersController.qr);
router.get('/numbers/:channelId/groups', canReadGroups, channelGuard, numbersController.groups);

// One number, as before: the account's default number (older dashboards and integrations)
router.post('/connect', requirePermission('can_manage_settings'), qrEnabled, whatsappController.connect);
router.post('/disconnect', requirePermission('can_manage_settings'), whatsappController.disconnect);
router.get('/status', whatsappController.getStatus);
router.get('/qr', requirePermission('can_manage_settings'), qrEnabled, whatsappController.getQr);
router.get('/groups', canReadGroups, channelGuard, whatsappController.getGroups);

module.exports = router;
