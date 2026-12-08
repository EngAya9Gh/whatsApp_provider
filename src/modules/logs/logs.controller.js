const logger = require('../../utils/logger');

const prisma = require('../../config/prisma');
const shiftService = require('../workforce/shift.service');
const { allowedChannelIds } = require('../channels/channel.access');
const { dayFilter } = require('../../utils/zonedDay');

const STATUSES = ['QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED'];

/**
 * The Logs page's filters: the recipient (part of the number), the exact status, and local days from / to (the
 * account's timezone, both included). An employee limited to some numbers sees only their numbers' messages, as in
 * analytics: with the QR sends from before numbers were kept apart when the oldest QR number is one of theirs.
 */
async function whereOf(req) {
  const tenantId = req.tenant.id;
  const { phone, status, from, to } = req.query;
  const where = { tenantId };

  if (status) {
    if (!STATUSES.includes(status)) throw { status: 400, message: `status must be one of ${STATUSES.join(', ')}`, code: 'INVALID_STATUS' };
    where.status = status;
  }
  // Numbers are stored without "+" or spaces, so "+966 50…" finds them too; group ids (…@g.us) stay as typed
  const search = typeof phone === 'string' ? phone.replace(/\s+/g, '').replace(/^\+/, '').slice(0, 45) : '';
  if (search) where.phone = { contains: search };
  if (from || to) {
    where.createdAt = dayFilter({ from, to }, await shiftService.getTimezone(tenantId));
  }

  const allowed = await allowedChannelIds(req);
  if (allowed) {
    const { includeUnnumbered } = await require('../whatsapp/qr.numbers').analyticsScope(tenantId, { allowedIds: allowed });
    where.OR = [{ channelId: { in: allowed } }, ...(includeUnnumbered ? [{ channelId: null }] : [])];
  }
  return where;
}

class LogsController {
  async getLogs(req, res, next) {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 20;
      const skip = (page - 1) * limit;
      const where = await whereOf(req);

      const [logs, total] = await Promise.all([
        prisma.messageLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit
        }),
        prisma.messageLog.count({ where })
      ]);

      res.status(200).json({
        success: true,
        data: logs,
        meta: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        }
      });
    } catch (error) {
      // A bad filter is the caller's mistake, not a server error
      if (!error?.status || error.status >= 500) logger.error('Get Logs error:', error);
      next(error);
    }
  }
}

module.exports = new LogsController();
