// /api/v1/payments — the business's payment gateway and its payment links (payment.service).
// Creating / checking / canceling a link happens inside a conversation: chat.routes /threads/:threadId/payment-links.
const express = require('express');
const payments = require('./payment.service');
const { authMiddleware, requirePermission, requireAnyPermission, memberKey } = require('../../middleware/auth.middleware');
const requireFeature = require('../../middleware/requireFeature');
const logger = require('../../utils/logger');

const router = express.Router();

const handle = (fn) => async (req, res, next) => {
  try {
    res.json({ success: true, data: await fn(req) });
  } catch (error) {
    if (error?.status) return res.status(error.status).json({ error: { message: error.message, code: error.code } });
    next(error);
  }
};

// ── Public: the gateways and the customer's browser (no login) ──
// Whatever arrives here only makes Wakeel ask the gateway again with the business's key.
router.post('/notify/:linkId', async (req, res) => {
  try {
    await payments.notify(req.params.linkId);
  } catch (err) {
    logger.error(`[Payments] Notification for ${req.params.linkId} failed: ${err.message}`);
  }
  res.json({ received: true });
});

router.post('/webhook/:provider', async (req, res) => {
  try {
    await payments.webhook(req.params.provider, req.body || {});
  } catch (err) {
    logger.error(`[Payments] ${req.params.provider} webhook failed: ${err.message}`);
  }
  res.json({ received: true });
});

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** The page the customer lands on after the gateway's payment page */
function returnPage(info) {
  const link = info?.link;
  const ar = !link || link.lang !== 'en';
  const t = (a, e) => (ar ? a : e);
  let icon = '⏳';
  let title = t('لم يكتمل الدفع بعد', 'The payment is not complete yet');
  let text = t('إذا دفعت للتو، ستصلك رسالة تأكيد في المحادثة خلال لحظات.', 'If you have just paid, a confirmation will reach you in the conversation in a moment.');
  let again = null;
  if (!link) {
    icon = '🔗'; title = t('الرابط غير موجود', 'This link was not found'); text = '';
  } else if (link.status === 'paid') {
    icon = '✅'; title = t('تم الدفع بنجاح', 'Payment received'); text = t('شكراً لك! يمكنك العودة إلى المحادثة.', 'Thank you! You can go back to the conversation.');
  } else if (link.status === 'refunded') {
    icon = '↩️'; title = t('تم استرداد هذا المبلغ', 'This payment was refunded'); text = '';
  } else if (link.status === 'expired' || link.status === 'canceled' || new Date(link.expiresAt) < new Date()) {
    icon = '⌛'; title = t('انتهت صلاحية رابط الدفع', 'This payment link has expired'); text = t('اطلب رابطاً جديداً في المحادثة.', 'Ask for a new link in the conversation.');
  } else if (link.url) {
    again = link.url;
  }
  const amount = link ? payments.money(link.amount, link.currency, ar ? 'ar' : 'en') : '';
  const wa = info?.businessPhone ? `https://wa.me/${info.businessPhone}` : null;
  return `<!doctype html><html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:light}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f6f8;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;color:#0f172a;padding:16px;box-sizing:border-box}
.card{background:#fff;border-radius:20px;box-shadow:0 10px 30px rgba(15,23,42,.08);padding:32px 24px;max-width:380px;width:100%;text-align:center}
.icon{font-size:52px;line-height:1}
h1{font-size:1.3rem;margin:16px 0 8px}
p{margin:0 0 8px;color:#475569;line-height:1.6}
.amount{font-size:1.6rem;font-weight:800;color:#0f172a;margin:12px 0 2px}
.what{color:#64748b;font-size:.95rem}
a.btn{display:block;margin-top:18px;padding:13px;border-radius:12px;text-decoration:none;font-weight:700}
.wa{background:#25D366;color:#fff}.again{background:#0f172a;color:#fff}
</style></head><body><main class="card">
<div class="icon">${icon}</div><h1>${escapeHtml(title)}</h1>
${link ? `<div class="amount" dir="ltr">${escapeHtml(amount)}</div><div class="what">${escapeHtml(link.description)}</div>` : ''}
${text ? `<p style="margin-top:14px">${escapeHtml(text)}</p>` : ''}
${again ? `<a class="btn again" href="${escapeHtml(again)}">${t('أكمل الدفع', 'Complete the payment')}</a>` : ''}
${wa ? `<a class="btn wa" href="${escapeHtml(wa)}">${t('العودة إلى واتساب', 'Back to WhatsApp')}</a>` : ''}
</main></body></html>`;
}

router.get('/return/:linkId', async (req, res) => {
  let info = null;
  try {
    info = await payments.returnInfo(req.params.linkId);
  } catch (err) {
    logger.error(`[Payments] Return page for ${req.params.linkId} failed: ${err.message}`);
  }
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  });
  res.status(info ? 200 : 404).send(returnPage(info));
});

// ── The dashboard ──
router.use(authMiddleware);
router.use(requireFeature('LIVE_CHAT'));
const peopleOnly = (req, res, next) => (req.isApiKey
  ? res.status(403).json({ error: { message: 'The payment gateway is managed from the dashboard' } })
  : next());

router.get('/gateway', requireAnyPermission('can_view_live_chat', 'can_manage_settings'), handle(req => payments.gateway(req.tenant.id)));
router.put('/gateway', peopleOnly, requirePermission('can_manage_settings'), handle(req => payments.connect(req.tenant.id, req.body || {}, memberKey(req))));
router.delete('/gateway', peopleOnly, requirePermission('can_manage_settings'), handle(req => payments.disconnect(req.tenant.id)));
router.get('/links', requirePermission('can_manage_settings'), handle(req => payments.list(req.tenant.id, req.query)));

module.exports = router;
