// The events of a QR number in the company's log (tenant.events.js), in Arabic for the admin: why it lost its
// connection (the code WhatsApp closed it with, Baileys' DisconnectReason), what the system does about it, and
// what a person has to do, if anything.
const events = require('./tenant.events');

// Baileys' DisconnectReason, plus 405 (WhatsApp refused an outdated WhatsApp Web version before any QR)
const REASONS = {
  401: { name: 'loggedOut', reason: 'أُلغي ربط الجهاز: من الجوال (الأجهزة المرتبطة ← تسجيل الخروج)، أو أنهى واتساب الجلسة بنفسه (مثلاً بعد بقاء الجوال دون إنترنت نحو 14 يوماً، أو إعادة تثبيت واتساب، أو تغيير الرقم)', advice: 'يلزم مسح الباركود من جديد' },
  403: { name: 'forbidden', reason: 'حظر واتساب الرقم', advice: 'الاعتراض على الحظر من تطبيق واتساب على الجوال، ثم إعادة الربط' },
  405: { name: 'connectionFailure', reason: 'رفض واتساب الاتصال لأن نسخة واتساب ويب التي يعلنها النظام قديمة', advice: 'يجلب النظام النسخة الحالية تلقائياً؛ إن تكرر: ضبط WA_WEB_VERSION في ملف البيئة' },
  408: { name: 'timedOut', reason: 'انقطع الاتصال بخوادم واتساب أو انتهت مهلته (غالباً شبكة السيرفر أو الجوال)', advice: 'يعيد النظام الاتصال تلقائياً' },
  411: { name: 'multideviceMismatch', reason: 'عدم توافق في ميزة الأجهزة المتعددة', advice: 'إعادة مسح الباركود إن تكرر' },
  428: { name: 'connectionClosed', reason: 'أغلق واتساب الاتصال (انقطاع شبكة، أو إعادة تشغيل من جهة واتساب)', advice: 'يعيد النظام الاتصال تلقائياً؛ تكراره الكثير يعني شبكة غير مستقرة' },
  440: { name: 'connectionReplaced', reason: 'فُتح اتصال آخر بالجلسة نفسها فأُغلق هذا: الجلسة تعمل في مكانين في الوقت نفسه', advice: 'التأكد من أن عملية الجلسات تعمل نسخة واحدة فقط (pm2 ls)، وأن ملفات الجلسة غير منسوخة إلى خادم آخر' },
  500: { name: 'badSession', reason: 'بيانات الجلسة لم تعد صالحة', advice: 'إن لم يعد الاتصال: إعادة مسح الباركود' },
  503: { name: 'unavailableService', reason: 'خدمة واتساب غير متاحة مؤقتاً', advice: 'يعيد النظام الاتصال تلقائياً' },
  515: { name: 'restartRequired', reason: 'طلب واتساب إعادة فتح الاتصال (طبيعي بعد مسح الباركود مباشرة)', advice: 'لا شيء: يعاد الاتصال فوراً' }
};
const UNKNOWN = { name: 'unknown', reason: 'انقطع الاتصال دون رمز معروف', advice: 'يعيد النظام الاتصال تلقائياً' };

const describe = (code) => ({ code: code ?? null, ...(REASONS[code] || UNKNOWN) });

function duration(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 90) return `${s} ثانية`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} دقيقة`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} ساعة` : `${Math.round(h / 24)} يوم`;
}

const label = (phone) => (phone ? `الرقم ${phone}` : 'الرقم');
const record = (tenantId, channelId, type, level, message, data = {}, extra = {}) =>
  events.record({ tenantId, channelId, type, level, category: 'qr', message, data, ...extra });

module.exports = {
  describe,

  /** A linked number's connection closed; another attempt follows in nextInMs */
  disconnected(tenantId, channelId, { code, error, attempt, nextInMs, phone }) {
    const d = describe(code);
    const routine = code === 515;
    return record(tenantId, channelId, 'qr.disconnected', routine ? 'info' : 'warn',
      `انقطع اتصال ${label(phone)} (رمز ${code ?? '—'}): ${d.reason}. محاولة إعادة الاتصال رقم ${attempt} بعد ${duration(nextInMs || 0)}.`,
      { code: d.code, codeName: d.name, reason: d.reason, advice: d.advice, error, attempt, nextInMs, phone },
      { key: `${tenantId}|qr.disconnected|${channelId}|${code ?? ''}` });
  },

  /** Several attempts failed: the dashboard now shows the number disconnected while the attempts go on */
  connectionLost(tenantId, channelId, { code, attempts, phone }) {
    const d = describe(code);
    return record(tenantId, channelId, 'qr.connection_lost', 'error',
      `تعذّرت إعادة اتصال ${label(phone)} بعد ${attempts} محاولات (آخر رمز ${code ?? '—'}: ${d.reason})، فظهر للعميل «غير متصل». الجلسة محفوظة والمحاولات مستمرة تلقائياً؛ لا حاجة لمسح الباركود ما لم يظهر «تسجيل خروج».`,
      { code: d.code, codeName: d.name, reason: d.reason, advice: d.advice, attempts, phone });
  },

  /** The connection is back after it closed */
  reconnected(tenantId, channelId, { downMs, attempts, phone }) {
    return record(tenantId, channelId, 'qr.reconnected', 'info',
      `عاد اتصال ${label(phone)} بعد انقطاع ${duration(downMs)} (${attempts} ${attempts === 1 ? 'محاولة' : 'محاولات'}).`,
      { downMs, attempts, phone });
  },

  linked(tenantId, channelId, { phone }) {
    return record(tenantId, channelId, 'qr.linked', 'info', `رُبط ${label(phone)} بمسح الباركود.`, { phone });
  },

  loggedOut(tenantId, channelId, { code, error, phone }) {
    const d = describe(code);
    return record(tenantId, channelId, 'qr.logged_out', 'error',
      `انفصل ${label(phone)} نهائياً (رمز ${code ?? '—'}): ${d.reason}. ${d.advice}.`,
      { code: d.code, codeName: d.name, reason: d.reason, advice: d.advice, error, phone });
  },

  banned(tenantId, channelId, { phone }) {
    const d = describe(403);
    return record(tenantId, channelId, 'qr.banned', 'error',
      `حظر واتساب ${label(phone)} (رمز 403)، فأُلغي ربطه وأُوقفت حملاته. ${d.advice}.`,
      { code: 403, codeName: d.name, phone });
  },

  alreadyLinked(tenantId, channelId, { phone, twinId }) {
    return record(tenantId, channelId, 'qr.already_linked', 'warn',
      `الجوال ${phone} مربوط مسبقاً على رقم آخر في الحساب، فأُلغي ربطه على هذا الرقم.`, { phone, twinId });
  },

  /** A number waiting for its scan never got a QR */
  linkFailed(tenantId, channelId, { code, attempts }) {
    const d = describe(code);
    return record(tenantId, channelId, 'qr.link_failed', 'warn',
      `لم يظهر رمز الربط (الباركود) بعد ${attempts} محاولات فتوقفت المحاولة (آخر رمز ${code ?? '—'}: ${d.reason}).`,
      { code: d.code, codeName: d.name, reason: d.reason, advice: d.advice, attempts });
  },

  /** What a person did from the dashboard or the API (actor: tenant.events actorOf) */
  linkStarted(tenantId, channelId, actor) {
    return record(tenantId, channelId, 'qr.link_started', 'info', 'طُلب باركود جديد لربط الرقم.', {}, { actor });
  },
  unlinked(tenantId, channelId, actor) {
    return record(tenantId, channelId, 'qr.unlinked', 'info', 'أُلغي ربط الرقم يدوياً من لوحة التحكم.', {}, { actor });
  },
  removed(tenantId, channelId, actor) {
    return record(tenantId, channelId, 'qr.removed', 'info', 'حُذف الرقم من الحساب.', {}, { actor });
  }
};
