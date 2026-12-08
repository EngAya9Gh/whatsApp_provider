const express = require('express');
const router = express.Router();
const chatController = require('./chat.controller');
const chatTagController = require('./chat.tag.controller');
const chatStageController = require('./chat.stage.controller');
const accessService = require('../workforce/access.service');
const { authMiddleware, requirePermission, requireAnyPermission } = require('../../middleware/auth.middleware');
const requireFeature = require('../../middleware/requireFeature');

router.use(authMiddleware);
router.use(requireFeature('LIVE_CHAT'));

// Tag & stage definitions are also read by the settings page and the flow builder
router.get('/tags', requireAnyPermission('can_view_live_chat', 'can_manage_settings', 'can_view_chatbot', 'can_view_analytics'), chatTagController.getTags.bind(chatTagController));
router.post('/tags', requirePermission('can_manage_settings'), chatTagController.createTag.bind(chatTagController));
router.put('/tags/:id', requirePermission('can_manage_settings'), chatTagController.updateTag.bind(chatTagController));
router.delete('/tags/:id', requirePermission('can_manage_settings'), chatTagController.deleteTag.bind(chatTagController));
router.get('/stages', requireAnyPermission('can_view_live_chat', 'can_manage_settings', 'can_view_chatbot', 'can_view_analytics'), chatStageController.getConfig.bind(chatStageController));
router.put('/stages', requirePermission('can_manage_settings'), chatStageController.saveConfig.bind(chatStageController));

// Everything below is the live chat itself
router.use(requirePermission('can_view_live_chat'));

// Sub-users only reach conversations inside their visibility scope (chat_scope)
router.param('threadId', accessService.threadParamGuard());

const multer = require('multer');
const path = require('path');
const fs = require('fs');

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const dir = path.join(__dirname, '../../../uploads/chat');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: function (req, file, cb) {
    cb(null, `chat-${Date.now()}${path.extname(file.originalname)}`);
  }
});
const upload = multer({ storage });

router.get('/threads', chatController.getThreads.bind(chatController));
router.get('/threads/:threadId', chatController.getThread.bind(chatController));
router.get('/threads/:threadId/messages', chatController.getMessages.bind(chatController));
// Search inside the conversation: matching messages with the page each one is on (chat.search.js)
router.get('/threads/:threadId/messages/search', async (req, res, next) => {
  try {
    const data = await require('./chat.search').searchMessages(req.tenant.id, req.params.threadId, req.query.q);
    res.json({ success: true, data });
  } catch (error) {
    if (error.status === 404) return res.status(404).json({ error: { message: error.message } });
    next(error);
  }
});
// Destructive: owner / settings managers only
router.delete('/threads/:threadId', requirePermission('can_manage_settings'), chatController.deleteThread.bind(chatController));
router.put('/threads/:threadId/name', chatController.renameThread.bind(chatController));
router.post('/threads/:threadId/messages', chatController.sendMessage.bind(chatController));
router.post('/threads/:threadId/template', chatController.sendTemplate.bind(chatController));
router.post('/upload', upload.single('file'), chatController.uploadMedia.bind(chatController));
router.get('/media/:mediaId', chatController.getMediaProxy.bind(chatController));

// Quick Replies
router.get('/quick-replies', chatController.getQuickReplies.bind(chatController));
router.post('/quick-replies', chatController.createQuickReply.bind(chatController));
router.delete('/quick-replies/:id', chatController.deleteQuickReply.bind(chatController));

// Composer quick actions (meeting link, saved places); the messages themselves go through POST .../messages
const chatActions = require('./chat.actions.service');
const { memberKey } = require('../../middleware/auth.middleware');
const handle = (fn) => async (req, res, next) => {
  try {
    res.json({ success: true, data: await fn(req) });
  } catch (error) {
    if (error?.status) return res.status(error.status).json({ error: { message: error.message, code: error.code } });
    next(error);
  }
};
router.get('/quick-actions', handle(req => chatActions.config(req.tenant.id, memberKey(req))));
router.put('/quick-actions/meeting-link', handle(req => chatActions.saveMeetingLink(req.tenant.id, memberKey(req), req.body?.link)));
router.post('/meetings', handle(req => chatActions.createMeeting(req.tenant.id, memberKey(req), req.body)));
router.post('/places/resolve', handle(req => chatActions.resolvePlace(req.body?.link)));
router.post('/places', requirePermission('can_manage_settings'), handle(req => chatActions.addPlace(req.tenant.id, req.body)));
router.delete('/places/:placeId', requirePermission('can_manage_settings'), handle(req => chatActions.removePlace(req.tenant.id, req.params.placeId)));

// Payment links (payments/payment.service): created at the business's gateway and sent in the conversation
const payments = require('../payments/payment.service');
router.post('/threads/:threadId/payment-links', handle(req => payments.createLink(req.tenant.id, req.params.threadId, req.body || {}, {
  key: memberKey(req),
  senderId: req.subUser ? req.subUser.id : null,
  name: req.subUser?.name || null
})));
router.post('/threads/:threadId/payment-links/:linkId/refresh', handle(req => payments.refresh(req.tenant.id, req.params.linkId, req.params.threadId)));
router.post('/threads/:threadId/payment-links/:linkId/cancel', handle(req => payments.cancel(req.tenant.id, req.params.linkId, req.params.threadId)));

// Conversation tags & stage
router.put('/threads/:threadId/tags', chatTagController.setThreadTags.bind(chatTagController));

router.put('/threads/:threadId/stage', chatStageController.setThreadStage.bind(chatStageController));

module.exports = router;
