// The tenant's Live Chat channels of every kind (WhatsApp numbers, website widgets), for the pages that
// work per channel: Live Chat, teams and shifts, working hours, team members' channel.
// ?include=qr adds the numbers linked by QR (no Live Chat), for the pages that give numbers out: team members
// and teams.
const express = require('express');
const { authMiddleware } = require('../../middleware/auth.middleware');
const { LIVE_CHAT_PROVIDERS } = require('./channel.kinds');

const prisma = require('../../config/prisma');
const router = express.Router();
router.use(authMiddleware);

router.get('/', async (req, res, next) => {
  try {
    const withQr = String(req.query.include || '').split(',').includes('qr');
    const channels = await prisma.whatsAppChannel.findMany({
      where: {
        tenantId: req.tenant.id,
        OR: [
          { providerType: { in: LIVE_CHAT_PROVIDERS } },
          ...(withQr ? [{ providerType: 'BAILEYS', status: { not: 'REMOVED' } }] : [])
        ]
      },
      select: { id: true, providerType: true, name: true, phoneNumber: true, displayPhoneNumber: true, status: true, isCoexistence: true, createdAt: true },
      orderBy: { createdAt: 'asc' }
    });
    res.json({ success: true, data: channels });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
