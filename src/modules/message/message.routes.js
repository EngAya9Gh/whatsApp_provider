const express = require('express');
const multer = require('multer');
const messageController = require('./message.controller');
const { validate, sendMessageSchema, sendMediaSchema, uploadMediaSchema, sendButtonsSchema, sendListSchema, sendLocationSchema } = require('./message.validation');
const { apiKeyMiddleware } = require('../../middleware/apiKey.middleware');
const { requirePermission } = require('../../middleware/auth.middleware');
const { messageRateLimiter } = require('../../middleware/rateLimiter.middleware');
const { channelGuard, ownQrNumber } = require('../channels/channel.access');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// All message routes require a valid API Key
router.use(apiKeyMiddleware);
router.use(requirePermission('can_send_message'));
// Employees limited to some numbers send only from those (multipart routes check again after multer)
router.use(channelGuard);

// Without a number these go from a QR number: the account's default one, or the employee's own (ownQrNumber)
router.post('/send', validate(sendMessageSchema), ownQrNumber, messageRateLimiter, messageController.sendMessage);
router.post('/send-media', validate(sendMediaSchema), ownQrNumber, messageRateLimiter, messageController.sendMedia);
router.post('/upload-media', upload.single('file'), channelGuard, validate(uploadMediaSchema), ownQrNumber, messageRateLimiter, messageController.uploadMedia);

// Interactive message routes
router.post('/send-buttons', upload.single('image'), channelGuard, ownQrNumber, messageController.sendButtons);
router.post('/send-list', ownQrNumber, messageController.sendList);
router.post('/send-location', ownQrNumber, messageController.sendLocation);
router.post('/send-meta-template', messageController.sendMetaTemplate);
router.post('/send-flow', messageController.sendFlow);

module.exports = router;
