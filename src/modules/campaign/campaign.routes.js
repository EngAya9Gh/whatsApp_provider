const express = require('express');
const multer = require('multer');
const path = require('path');
const campaignController = require('./campaign.controller');
const { authMiddleware, requirePermission, requireAnyPermission } = require('../../middleware/auth.middleware');
const requireFeature = require('../../middleware/requireFeature');
const prisma = require('../../config/prisma');
const { allowedChannelIds, channelGuard, ownQrNumber } = require('../channels/channel.access');

const router = express.Router();

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const fs = require('fs');
    if (file.fieldname === 'image') {
      const dir = 'uploads/campaigns/';
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      cb(null, dir);
    } else {
      const dir = 'uploads/';
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      cb(null, dir);
    }
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({ storage: storage, limits: { fileSize: 10 * 1024 * 1024 } }); // 10MB limit

// Require Dashboard Login and feature access (allowing both Baileys and Meta campaigns)
router.use(authMiddleware);
router.use((req, res, next) => {
  // Allow if they have either Baileys Campaign or Meta Campaign feature
  const features = req.tenant.customFeatures || {};
  if (features.BAILEYS_CAMPAIGN || features.META_CAMPAIGN || req.tenant.metaEnabled) {
    next();
  } else {
    return res.status(403).json({ error: 'Feature requires PRO plan or Meta enabled' });
  }
});

// Employees limited to some numbers: only those numbers' campaigns (the number in the body/query, or the
// campaign's own number for /:id routes; campaigns without a number stay open)
router.use(channelGuard);
router.param('id', async (req, res, next, id) => {
  try {
    const ids = await allowedChannelIds(req);
    if (!ids) return next();
    const campaign = await prisma.campaign.findFirst({ where: { id, tenantId: req.tenant.id }, select: { channelId: true } });
    if (!campaign?.channelId || ids.includes(campaign.channelId)) return next();
    return res.status(403).json({ error: { code: 'CHANNEL_NOT_ALLOWED', message: 'You do not have access to this number' } });
  } catch (err) {
    next(err);
  }
});

const canView = requirePermission('can_view_campaigns');
const canList = requireAnyPermission('can_view_campaigns', 'can_view_chatbot');
const canCreate = requirePermission('can_create_campaigns');

// A QR campaign without a number goes from the default number, or the employee's own (ownQrNumber)
const qrCampaignNumber = (req, res, next) => (req.body?.campaignType === 'META' ? next() : ownQrNumber(req, res, next));

router.post('/', canCreate, upload.fields([{ name: 'file', maxCount: 1 }, { name: 'image', maxCount: 1 }]), channelGuard, qrCampaignNumber, campaignController.createCampaign);
router.post('/audience-preview', canCreate, upload.single('file'), channelGuard, campaignController.previewAudience);
router.get('/sample-file', canCreate, campaignController.sampleFile);
router.put('/:id', canCreate, upload.fields([{ name: 'image', maxCount: 1 }]), channelGuard, campaignController.updateCampaign);
router.post('/:id/start', canCreate, campaignController.startCampaign);
router.post('/:id/retry', canCreate, campaignController.retryFailed);
router.post('/:id/pause', canCreate, campaignController.pauseCampaign);
router.post('/:id/resume', canCreate, campaignController.resumeCampaign);
router.post('/:id/stop', canCreate, campaignController.stopCampaign);
router.get('/:id/targets', canView, campaignController.getTargets);
router.get('/:id/stats', canView, campaignController.getCampaignStats);
router.get('/:id/interactions', canView, campaignController.getInteractions);
router.get('/:id/export', canView, campaignController.exportCampaignData);
router.get('/:id', canView, campaignController.getCampaign);
router.get('/', canList, campaignController.getCampaigns);

module.exports = router;
