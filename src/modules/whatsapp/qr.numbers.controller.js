// /api/whatsapp/numbers: the company's numbers linked by QR (qr.numbers.js). Managers (the owner, API keys,
// can_manage_settings) link, rename, give out, unlink and remove every number; an employee with
// can_link_own_number links their own number from their panel and can scan it again or unlink it.
const qrNumbers = require('./qr.numbers');
const whatsappService = require('./whatsapp.service');
const { allowedChannelIds } = require('../channels/channel.access');
const qrEvents = require('../events/qr.events');
const { actorOf } = require('../events/tenant.events');

/** Who is linking: the employee linking from their own panel receives the QR in their own room */
const linkingBy = (req) => (req.isSubUser && !qrNumbers.canManage(req) ? req.subUser.id : null);
const send = (res, status, data) => res.status(status).json({ success: true, data });
const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

class QrNumbersController {
  /** The numbers this person may see, what they may do, and (managers) the plan's limit */
  async list(req, res, next) {
    try {
      const tenantId = req.tenant.id;
      const manage = qrNumbers.canManage(req);
      const allowedIds = manage ? null : await allowedChannelIds(req);
      const [numbers, own, limits] = await Promise.all([
        qrNumbers.list(tenantId, { allowedIds }),
        qrNumbers.ownNumber(req),
        manage ? require('../billing/addon.service').limits(tenantId).then(l => l.QR_NUMBERS).catch(() => null) : null
      ]);
      send(res, 200, {
        numbers,
        limits,
        me: {
          canManage: manage,
          canLinkOwn: qrNumbers.canLinkOwn(req),
          ownNumberId: own ? own.id : null,
          // An employee whose assigned number is another kind (a Meta number) links nothing here
          hasOtherNumber: !!(req.isSubUser && req.subUser.channelId && !own)
        }
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * A new number and its QR. A manager may name it and choose who works on it; an employee links their own
   * number (it becomes their assigned number), once: after that they scan the same number again.
   */
  async add(req, res, next) {
    try {
      const tenantId = req.tenant.id;
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      let number;
      if (qrNumbers.canManage(req)) {
        const members = Array.isArray(req.body?.members) ? req.body.members : [];
        number = await qrNumbers.create(tenantId, { name, by: req.isSubUser ? req.subUser.id : null, members });
      } else if (qrNumbers.canLinkOwn(req)) {
        const own = await qrNumbers.ownNumber(req);
        if (own) return refuse(res, 409, 'OWN_NUMBER_EXISTS', 'You already have a number: scan it again instead');
        if (req.subUser.channelId) return refuse(res, 409, 'OTHER_NUMBER_ASSIGNED', 'You already work on another number: ask your manager');
        number = await qrNumbers.create(tenantId, { name: name || req.subUser.name, by: req.subUser.id, members: [req.subUser.id] });
      } else {
        return refuse(res, 403, 'FORBIDDEN', 'You do not have permission to link numbers');
      }
      const started = await whatsappService.connect(tenantId, number.id, { by: linkingBy(req) });
      qrEvents.linkStarted(tenantId, number.id, actorOf(req));
      send(res, 201, { ...started, number: (await qrNumbers.list(tenantId, { allowedIds: [number.id] }))[0] || null });
    } catch (error) {
      next(error);
    }
  }

  /** Rename the number and/or set the employees who work on it (managers) */
  async update(req, res, next) {
    try {
      const { name, members } = req.body || {};
      const number = await qrNumbers.update(req.tenant.id, req.params.channelId, { name, members });
      send(res, 200, (await qrNumbers.list(req.tenant.id, { allowedIds: [number.id] }))[0] || null);
    } catch (error) {
      next(error);
    }
  }

  /** A new QR for the number (a phone linked on it is logged out first) */
  async connect(req, res, next) {
    try {
      const number = await qrNumbers.assertCanLink(req, req.params.channelId);
      const started = await whatsappService.connect(req.tenant.id, number.id, { by: linkingBy(req) });
      qrEvents.linkStarted(req.tenant.id, number.id, actorOf(req));
      send(res, 200, started);
    } catch (error) {
      next(error);
    }
  }

  /** Logs the phone out; the number stays, ready to be scanned again */
  async disconnect(req, res, next) {
    try {
      const number = await qrNumbers.assertCanLink(req, req.params.channelId);
      const result = await whatsappService.disconnect(req.tenant.id, number.id);
      qrEvents.unlinked(req.tenant.id, number.id, actorOf(req));
      send(res, 200, result);
    } catch (error) {
      next(error);
    }
  }

  /** The QR to scan now (null when there is none: connected, or not started) and the number's state */
  async qr(req, res, next) {
    try {
      const number = await qrNumbers.assertCanLink(req, req.params.channelId);
      const qr = await whatsappService.getQr(req.tenant.id, number.id);
      const fresh = await qrNumbers.get(req.tenant.id, number.id);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      send(res, 200, { qr, status: fresh.status, phoneNumber: fresh.phoneNumber || null, error: qrNumbers.settingsOf(fresh).error || null });
    } catch (error) {
      next(error);
    }
  }

  /** Takes the number off the account: its phone is logged out, nobody works on it, it stops counting (managers) */
  async remove(req, res, next) {
    try {
      const number = await qrNumbers.get(req.tenant.id, req.params.channelId);
      await whatsappService.disconnect(req.tenant.id, number.id);
      await qrNumbers.markRemoved(req.tenant.id, number.id);
      qrEvents.removed(req.tenant.id, number.id, actorOf(req));
      send(res, 200, { channelId: number.id, status: qrNumbers.REMOVED });
    } catch (error) {
      next(error);
    }
  }

  async groups(req, res, next) {
    try {
      const number = await qrNumbers.get(req.tenant.id, req.params.channelId);
      send(res, 200, await whatsappService.getGroups(req.tenant.id, number.id));
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new QrNumbersController();
