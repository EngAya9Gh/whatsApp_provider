// Salla's notifications to the Wakeel app (the app's "رابط استقبال التنبيهات" on portal.salla.partners):
//   POST /api/v1/integrations/salla/webhook
// Each one is signed: X-Salla-Signature = HMAC-SHA256 of the raw body with SALLA_WEBHOOK_SECRET (the app's
// "مفتاح التنبيهات السري", protection "التوقيع"), checked in constant time. An unsigned or wrongly signed call
// changes nothing. Salla gets its 200 at once; the work follows, and a delivery Salla repeats is done once.
const crypto = require('crypto');
const express = require('express');
const logger = require('../../../utils/logger');
const normalize = require('./salla.normalize');

const PLATFORM = 'salla';
const SEEN_TTL_S = 3 * 24 * 3600;
const router = express.Router();

/** Is this body signed with our webhook secret? */
function verifySignature(rawBody, signature, secret = process.env.SALLA_WEBHOOK_SECRET) {
  if (!secret || !rawBody || typeof signature !== 'string') return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const given = signature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
}

/** True the first time this exact delivery is seen (Redis), always true without Redis */
async function firstTime(rawBody) {
  try {
    const { redisClient } = require('../../../config/redis');
    if (redisClient.status !== 'ready') return true;
    const key = `salla:seen:${crypto.createHash('sha256').update(rawBody).digest('hex')}`;
    return (await redisClient.set(key, '1', 'EX', SEEN_TTL_S, 'NX')) === 'OK';
  } catch (e) {
    return true;
  }
}

/** One event in Salla's envelope { event, merchant, created_at, data } → the store integration */
async function handle(body) {
  const stores = require('../store.service');
  const event = String(body?.event || '');
  const merchant = body?.merchant;
  const data = body?.data || {};
  if (!merchant) return { ignored: 'no merchant' };

  switch (event) {
    case 'app.store.authorize':
      return stores.authorized(PLATFORM, merchant, {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: require('./salla.api').expiryOf(data.expires, data.expires_in),
        scope: data.scope || null
      });
    case 'app.installed':
      // Carries the app's details only; the store's come from its owner's info after app.store.authorize
      return stores.installed(PLATFORM, merchant, {});
    case 'app.uninstalled':
      return stores.uninstalled(PLATFORM, merchant);
    case 'app.settings.updated':
      // data.settings = the fields of the app's settings form; ours is link_code (text, not public)
      return stores.settingsSaved(PLATFORM, merchant, { linkCode: data.settings?.link_code || null });
    case 'app.trial.started':
    case 'app.trial.expired':
    case 'app.trial.canceled':
    case 'app.subscription.started':
    case 'app.subscription.renewed':
    case 'app.subscription.expired':
    case 'app.subscription.canceled':
      return stores.subscription(PLATFORM, merchant, {
        plan: data.plan_name || data.plan?.name || data.name || null,
        state: event.split('.').slice(1).join('.'),
        endsAt: data.end_date || data.expired_at || data.end_at || null
      });
    case 'order.created':
      return stores.orderCreated(PLATFORM, merchant, normalize.order(data));
    case 'order.status.updated':
      // { id (the history entry), status (its name), note, order: { … } }
      return stores.orderStatus(PLATFORM, merchant, normalize.order(data.order || {}));
    case 'order.updated':
      return stores.orderStatus(PLATFORM, merchant, normalize.order(data));
    case 'abandoned.cart':
    case 'abandoned.cart.update':
      return stores.cartAbandoned(PLATFORM, merchant, normalize.cart(data));
    default:
      return { ignored: event };
  }
}

router.post('/webhook', async (req, res) => {
  const raw = req.rawBody;
  if (!verifySignature(raw, req.get('x-salla-signature'))) {
    logger.warn(`[Salla] Webhook refused: ${process.env.SALLA_WEBHOOK_SECRET ? 'bad signature' : 'SALLA_WEBHOOK_SECRET is not set'}`);
    return res.status(401).json({ error: 'Invalid signature' });
  }
  res.status(200).json({ ok: true });
  if (!(await firstTime(raw))) return;
  handle(req.body).catch(err => logger.error(`[Salla] ${req.body?.event} for ${req.body?.merchant}: ${err.message}`));
});

module.exports = router;
module.exports.verifySignature = verifySignature;
module.exports.handle = handle;
