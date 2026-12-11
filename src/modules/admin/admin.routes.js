const express = require('express');
const adminController = require('./admin.controller');
const adminAuthService = require('./admin.auth');

const router = express.Router();

// Every admin route below is guarded (admin.auth.js): an admin token, opened with the current password
const { adminAuth, adminAuthPending, clientIp } = adminAuthService;
const answer = (fn) => async (req, res, next) => {
  try {
    res.json({ success: true, data: await fn(req, res) });
  } catch (err) {
    if (!err?.status) return next(err);
    if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
    res.status(err.status).json({ success: false, error: err.message, code: err.code || null });
  }
};

// Sign in (public): 10 wrong passwords in 15 minutes from one address, then 15 minutes' wait
router.post('/auth/login', answer(req => adminAuthService.login(req.body?.email, req.body?.password, { ip: clientIp(req) })));
// Who is signed in, and a new password (also for a session opened with the default password)
router.get('/auth/me', adminAuthPending, answer(() => adminAuthService.me()));
router.put('/auth/password', adminAuthPending, answer(req => adminAuthService.changePassword(req.body?.currentPassword, req.body?.newPassword, { ip: clientIp(req) })));

// Server logs of the three pm2 processes (server.logs.js): the files, the last lines (search, level), a download
router.get('/system/logs', adminAuth, answer(() => require('./server.logs').listFiles()));
router.get('/system/logs/:name', adminAuth, answer(req => require('./server.logs').readFile(req.params.name, req.query)));
router.get('/system/logs/:name/download', adminAuth, async (req, res, next) => {
  try {
    await require('./server.logs').streamFile(req.params.name, res);
  } catch (err) {
    if (res.headersSent) return res.end();
    err?.status ? res.status(err.status).json({ success: false, error: err.message }) : next(err);
  }
});

// The companies' event logs (modules/events): one company's, and the warnings and errors of all of them
router.get('/tenants/:id/events', adminAuth, answer(req => require('../events/tenant.events').list(req.params.id, req.query)));
router.get('/tenants/:id/events/summary', adminAuth, answer(req => require('../events/tenant.events').summary(req.params.id)));
router.get('/events', adminAuth, answer(req => require('../events/tenant.events').listAll(req.query)));

// Protected: Admin routes
router.get('/stats', adminAuth, adminController.getStats.bind(adminController));

// System health: Redis, databases and background queues (is the worker running? are jobs piling up?)
router.get('/system/health', adminAuth, async (req, res, next) => {
  try {
    res.json({ success: true, data: await require('./system.health').getHealth() });
  } catch (error) {
    next(error);
  }
});
router.post('/system/queues/:name/clean-failed', adminAuth, async (req, res, next) => {
  try {
    res.json({ success: true, data: { removed: await require('./system.health').cleanFailed(req.params.name) } });
  } catch (error) {
    next(error);
  }
});
// AI usage per account for a month (?month=2026-11): tokens on the shared GEMINI_API_KEY vs their own keys
router.get('/ai-usage', adminAuth, async (req, res, next) => {
  try {
    res.json({ success: true, data: await require('../ai/ai.usage').platformUsage(req.query.month) });
  } catch (error) {
    next(error);
  }
});
// "Log in as customer": a 30-minute owner session in the customer's dashboard (the customer is not notified)
router.post('/tenants/:id/impersonate', adminAuth, async (req, res, next) => {
  try {
    const data = await require('./impersonation.service').start(req.admin.email, req.params.id, { ip: req.ip, userAgent: req.headers['user-agent'] });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});
router.get('/tenants/:id/impersonations', adminAuth, async (req, res, next) => {
  try {
    res.json({ success: true, data: await require('./impersonation.service').list(req.params.id) });
  } catch (error) {
    next(error);
  }
});
// Coupons for subscription invoices, and referrals
const sendErr = (res, next) => (err) => (err.status ? res.status(err.status).json({ success: false, message: err.message }) : next(err));
router.get('/coupons', adminAuth, (req, res, next) => require('../billing/coupon.service').listCoupons().then(data => res.json({ success: true, data })).catch(sendErr(res, next)));
router.post('/coupons', adminAuth, (req, res, next) => require('../billing/coupon.service').createCoupon(req.body || {}).then(data => res.json({ success: true, data })).catch(sendErr(res, next)));
router.patch('/coupons/:id', adminAuth, (req, res, next) => require('../billing/coupon.service').setActive(req.params.id, req.body?.isActive).then(data => res.json({ success: true, data })).catch(sendErr(res, next)));
router.get('/referrals', adminAuth, (req, res, next) => require('../billing/referral.service').listAll().then(data => res.json({ success: true, data })).catch(sendErr(res, next)));
router.put('/referral-settings', adminAuth, async (req, res, next) => {
  try {
    const raw = req.body?.rewardAmount;
    const amount = raw === '' || raw === null || raw === undefined ? null : Number(raw);
    if (amount !== null && !(amount >= 0)) return res.status(400).json({ success: false, message: 'The reward must be 0 or more' });
    const prisma = require('../../config/prisma');
    const settings = await prisma.systemSetting.findUnique({ where: { id: 'GLOBAL' } });
    const data = { ...(settings?.data || {}), referralRewardAmount: amount };
    await prisma.systemSetting.upsert({ where: { id: 'GLOBAL' }, update: { data }, create: { id: 'GLOBAL', data } });
    res.json({ success: true, data: { rewardAmount: amount } });
  } catch (error) { next(error); }
});

// Add-ons of one account (extra team members / numbers) and cancelling one
router.get('/tenants/:id/addons', adminAuth, (req, res, next) => Promise.all([require('../billing/addon.service').limits(req.params.id), require('../billing/addon.service').list(req.params.id)])
  .then(([limits, purchases]) => res.json({ success: true, data: { limits, purchases } })).catch(sendErr(res, next)));
router.post('/addons/:id/cancel', adminAuth, (req, res, next) => require('../billing/addon.service').cancel(req.params.id).then(data => res.json({ success: true, data })).catch(sendErr(res, next)));

// Monthly AI quota per plan on the shared key, in tokens ({ FREE: 50000, PRO: null = no limit, … })
router.put('/ai-quotas', adminAuth, async (req, res, next) => {
  try {
    res.json({ success: true, data: await require('../ai/ai.quota').savePlanQuotas(req.body || {}) });
  } catch (error) {
    next(error);
  }
});
router.get('/tenants', adminAuth, adminController.getTenants.bind(adminController));
router.get('/tenants/:id', adminAuth, adminController.getTenantById.bind(adminController));
router.put('/tenants/:id/plan', adminAuth, adminController.updatePlan.bind(adminController));
router.put('/tenants/:id/toggle', adminAuth, adminController.toggleTenant.bind(adminController));
router.put('/tenants/:id/settings', adminAuth, adminController.updateSettings.bind(adminController));
router.get('/tenants/:id/qr-safety', adminAuth, adminController.getQrSafety.bind(adminController));
router.post('/tenants/:id/meta-channel', adminAuth, adminController.addMetaChannel.bind(adminController));
router.post('/tenants/:id/meta-channels/:channelId/test', adminAuth, adminController.testMetaConnection.bind(adminController));
router.put('/tenants/:id/password', adminAuth, adminController.resetTenantPassword.bind(adminController));
router.put('/tenants/:id/wallet', adminAuth, adminController.updateWalletBalance.bind(adminController));
router.get('/tenants/:id/wallet/transactions', adminAuth, adminController.getWalletTransactions.bind(adminController));
router.post('/tenants/:id/invoices', adminAuth, adminController.createInvoice.bind(adminController));
router.get('/tenants/:id/unbilled-usage', adminAuth, adminController.getUnbilledUsage.bind(adminController));
router.get('/invoices', adminAuth, adminController.getAllInvoices.bind(adminController));
router.put('/invoices/:id/status', adminAuth, adminController.updateInvoiceStatus.bind(adminController));

// System Settings
router.get('/settings', adminAuth, adminController.getSystemSettings.bind(adminController));
router.put('/settings', adminAuth, adminController.updateSystemSettings.bind(adminController));

module.exports = router;
