// The features a plan or an account can have, as the API checks them (requireFeature / entitlement.service).
// The admin console shows the same keys, grouped: admin-dashboard/src/utils/featureCatalog.js.
const META_FEATURES = ['META_API', 'META_SEND_MESSAGE', 'META_CAMPAIGN', 'META_AUTORESPONDER', 'META_TEMPLATES'];
const QR_FEATURES = ['BAILEYS_SEND_MESSAGE', 'BAILEYS_CAMPAIGN', 'BAILEYS_AUTORESPONDER', 'TEMPLATES'];
const SHARED_FEATURES = ['LIVE_CHAT', 'EXCEL_EXPORT', 'API_ACCESS'];
const ALL_FEATURES = [...META_FEATURES, ...QR_FEATURES, ...SHARED_FEATURES];

/**
 * What a new account gets at sign-up on top of its plan, so it can try the product right away
 * (admin console › Settings › New accounts, stored as signupFeatures). Not set = everything.
 */
function signupFeatures(settingsData) {
  const chosen = settingsData?.signupFeatures;
  return Array.isArray(chosen) ? ALL_FEATURES.filter(k => chosen.includes(k)) : [...ALL_FEATURES];
}

/**
 * The new account's own feature overrides (only what its plan lacks) and the official-API switch
 * (on when any Meta feature is open, the same rule as the admin console).
 */
function signupAccess(planFlags = [], settingsData) {
  const opened = signupFeatures(settingsData);
  const plan = Array.isArray(planFlags) ? planFlags : [];
  const customFeatures = {};
  for (const key of opened) if (!plan.includes(key)) customFeatures[key] = true;
  const all = new Set([...plan, ...opened]);
  return { customFeatures, metaEnabled: META_FEATURES.some(k => all.has(k)), opened };
}

module.exports = { META_FEATURES, QR_FEATURES, SHARED_FEATURES, ALL_FEATURES, signupFeatures, signupAccess };
