const analyticsService = require('./analytics.service');

/** The numbers this person may see (null = every number): an employee limited to some numbers sees only theirs */
const allowedIdsOf = (req) => require('../channels/channel.access').allowedChannelIds(req);

/** The period asked for: the last `days` days, or whole local days from / to (YYYY-MM-DD, both included) */
const periodOf = (req) => ({ days: req.query.days, from: req.query.from, to: req.query.to });

class AnalyticsController {
  async getMeta(req, res, next) {
    try {
      const data = await analyticsService.getMetaAnalytics(req.tenant.id, {
        ...periodOf(req),
        channelId: req.query.channelId || null,
        allowedIds: await allowedIdsOf(req)
      });
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  async getTickets(req, res, next) {
    try {
      const data = await analyticsService.getTicketAnalytics(req.tenant.id, {
        ...periodOf(req),
        channelId: req.query.channelId || null,
        allowedIds: await allowedIdsOf(req)
      });
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  async getQr(req, res, next) {
    try {
      const data = await analyticsService.getQrAnalytics(req.tenant.id, {
        ...periodOf(req),
        channelId: req.query.channelId || null,
        allowedIds: await allowedIdsOf(req)
      });
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new AnalyticsController();
