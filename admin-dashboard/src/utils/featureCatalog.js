// The features an admin can switch on for a plan or a tenant, grouped the way people think about them:
// the official Meta API, the QR (WhatsApp Web) connection, and the tools both use.
// Keys are the ones the dashboard and the API already check (hasFeature / requireFeature).
export const FEATURE_GROUPS = [
  {
    key: 'meta',
    title: 'Meta Cloud API',
    titleAr: 'واتساب الرسمي (Meta)',
    badge: 'Official',
    badgeAr: 'رسمي',
    description: 'Official WhatsApp Business API: templates, 24h window, delivery receipts.',
    descriptionAr: 'واجهة واتساب للأعمال الرسمية: القوالب ونافذة 24 ساعة وإشعارات التسليم.',
    features: [
      { key: 'META_API', label: 'Connection & analytics', labelAr: 'الربط والتحليلات', hint: 'Meta connection page and Meta analytics', hintAr: 'صفحة ربط Meta وتحليلاتها' },
      { key: 'META_SEND_MESSAGE', label: 'Send messages', labelAr: 'إرسال رسائل', hint: 'Send Message page for Meta numbers', hintAr: 'صفحة الإرسال للأرقام الرسمية' },
      { key: 'META_CAMPAIGN', label: 'Campaigns', labelAr: 'الحملات', hint: 'Bulk campaigns through Meta templates', hintAr: 'حملات جماعية بقوالب Meta' },
      { key: 'META_AUTORESPONDER', label: 'Auto responder', labelAr: 'الرد الآلي', hint: 'Auto replies, flows and AI agent on Meta numbers', hintAr: 'الردود الآلية وسير المحادثة والموظف الذكي' },
      { key: 'META_TEMPLATES', label: 'Message templates', labelAr: 'قوالب الرسائل', hint: 'Create and manage Meta templates', hintAr: 'إنشاء قوالب Meta وإدارتها' }
    ]
  },
  {
    key: 'qr',
    title: 'QR Connection',
    titleAr: 'الربط بالباركود (QR)',
    badge: 'WhatsApp Web',
    badgeAr: 'واتساب ويب',
    description: 'Link a phone by scanning a QR code.',
    descriptionAr: 'ربط جوال بمسح رمز QR.',
    features: [
      { key: 'BAILEYS_SEND_MESSAGE', label: 'Send messages', labelAr: 'إرسال رسائل', hint: 'Send Message page for QR numbers', hintAr: 'صفحة الإرسال لأرقام الباركود' },
      { key: 'BAILEYS_CAMPAIGN', label: 'Campaigns', labelAr: 'الحملات', hint: 'Bulk campaigns from a QR number', hintAr: 'حملات جماعية من رقم باركود' },
      { key: 'BAILEYS_AUTORESPONDER', label: 'Auto responder', labelAr: 'الرد الآلي', hint: 'Auto replies on QR numbers', hintAr: 'ردود آلية على أرقام الباركود' },
      { key: 'TEMPLATES', label: 'Message templates', labelAr: 'قوالب الرسائل', hint: 'Saved message templates for QR sending', hintAr: 'قوالب محفوظة لإرسال الباركود' }
    ]
  },
  {
    key: 'general',
    title: 'Shared tools',
    titleAr: 'أدوات مشتركة',
    badge: 'Both',
    badgeAr: 'للنوعين',
    description: 'Used with either connection.',
    descriptionAr: 'بتشتغل مع أي نوع ربط.',
    features: [
      { key: 'LIVE_CHAT', label: 'Live Chat', labelAr: 'المحادثات والتذاكر', hint: 'Shared inbox, tickets and team chat', hintAr: 'صندوق المحادثات المشترك والتذاكر ومحادثات الفريق' },
      { key: 'EXCEL_EXPORT', label: 'Excel export', labelAr: 'تصدير Excel', hint: 'Export reports and contacts', hintAr: 'تصدير التقارير وجهات الاتصال' },
      { key: 'API_ACCESS', label: 'API access', labelAr: 'الربط البرمجي (API)', hint: 'API keys and developer tools', hintAr: 'مفاتيح الـ API وأدوات المطورين' }
    ]
  }
]

export const ALL_FEATURE_KEYS = FEATURE_GROUPS.flatMap(g => g.features.map(f => f.key))
export const META_FEATURE_KEYS = FEATURE_GROUPS.find(g => g.key === 'meta').features.map(f => f.key)

/**
 * The features a tenant really has: the plan's features, then the tenant's own overrides
 * (true adds, false removes) - the same rule the API applies when it checks access.
 */
export function effectiveFeatures(planFeatures = [], custom = {}) {
  const set = new Set(planFeatures)
  for (const k of ALL_FEATURE_KEYS) {
    if (!custom || !(k in custom)) continue
    if (custom[k]) set.add(k); else set.delete(k)
  }
  return [...set]
}

/**
 * The overrides to store for a chosen set of features: only what differs from the plan, so switching a
 * feature back to the plan's value removes its override. Other keys in `custom` (company details, ticket
 * settings…) are returned untouched.
 */
export function toOverrides(next = [], planFeatures = [], custom = {}) {
  const out = { ...(custom || {}) }
  for (const k of ALL_FEATURE_KEYS) {
    const on = next.includes(k)
    if (on === planFeatures.includes(k)) delete out[k]
    else out[k] = on
  }
  return out
}

/** The official-API switch follows the Meta section: any Meta feature on = Meta enabled. */
export const metaEnabledFor = (features = []) => META_FEATURE_KEYS.some(k => features.includes(k))
