// The single-number QR routes from before several numbers (/api/whatsapp/connect, /qr, /status, /disconnect,
// /groups): they work on the account's default number (qr.numbers defaultNumber), so older dashboards and
// integrations keep working. The QR page uses /api/whatsapp/numbers (qr.numbers.controller.js).
const whatsappService = require('./whatsapp.service');
const qrNumbers = require('./qr.numbers');
const { allowedChannelIds } = require('../channels/channel.access');
const logger = require('../../utils/logger');
const qrEvents = require('../events/qr.events');
const { actorOf } = require('../events/tenant.events');

class WhatsAppController {
  /** Starts linking the default number (the account's first number when it has none yet) */
  async connect(req, res, next) {
    try {
      const tenantId = req.tenant.id;
      const number = (await qrNumbers.defaultNumber(tenantId))
        || await qrNumbers.create(tenantId, { by: req.isSubUser ? req.subUser.id : null });
      const result = await whatsappService.connect(tenantId, number.id);
      qrEvents.linkStarted(tenantId, number.id, actorOf(req));
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      logger.error('WhatsApp Connect error:', error);
      next(error);
    }
  }

  async disconnect(req, res, next) {
    try {
      const tenantId = req.tenant.id;
      const number = await qrNumbers.defaultNumber(tenantId);
      const result = number ? await whatsappService.disconnect(tenantId, number.id) : { status: 'DISCONNECTED' };
      if (number) qrEvents.unlinked(tenantId, number.id, actorOf(req));
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      logger.error('WhatsApp Disconnect error:', error);
      next(error);
    }
  }

  async getQr(req, res, next) {
    try {
      const tenantId = req.tenant.id;
      const number = await qrNumbers.defaultNumber(tenantId);
      const qr = number ? await whatsappService.getQr(tenantId, number.id) : null;
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.json({ data: qr });
    } catch (error) {
      next(error);
    }
  }

  async getStatus(req, res, next) {
    try {
      const tenantId = req.tenant.id;
      const result = await whatsappService.getStatus(tenantId);
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }

  /** The groups of a number: ?channelId=, or the person's default number */
  async getGroups(req, res, next) {
    try {
      const tenantId = req.tenant.id;
      const named = req.query.channelId || req.query.channel_id || null;
      const number = named
        ? await qrNumbers.get(tenantId, named)
        : await qrNumbers.defaultNumber(tenantId, await allowedChannelIds(req));
      if (!number) throw { status: 400, message: 'WhatsApp session is not connected' };
      const result = await whatsappService.getGroups(tenantId, number.id);
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new WhatsAppController();
