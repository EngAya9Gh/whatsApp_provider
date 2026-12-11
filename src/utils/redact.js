// Hides secrets in text shown to the admin (server logs, the companies' event logs): bearer tokens, JWTs,
// API keys, Meta access tokens, and the value after password= / token= / secret= / api_key= and the like.
// Applied to what is shown, never trusted as the only protection: secrets should not be logged at all.
const RULES = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [hidden]'],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[jwt hidden]'],
  [/\b(?:sk|pk|rk|wk|whsec)_[A-Za-z0-9_]{16,}/g, '[key hidden]'],
  [/\bEAA[A-Za-z0-9]{30,}/g, '[token hidden]'],
  // "password": "…", password=…, api_key: …, X-Api-Key: …
  [/((?:pass(?:word|wd)?|secret|token|api[_-]?key|access[_-]?key|authorization|cookie)["']?\s*[:=]\s*["']?)([^"'\s,&;}]{3,})/gi, '$1[hidden]']
];

function redactText(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}

// Keys whose value is never shown, whatever it looks like
const SECRET_KEY = /pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|authorization|cookie|creds|private[_-]?key|otp/i;

/**
 * A copy of `value` that is safe and small enough to keep: secret keys hidden, text redacted and cut at
 * maxString, at most maxDepth levels, maxKeys keys per object and maxItems items per list.
 */
function redactValue(value, { maxString = 500, maxDepth = 4, maxKeys = 30, maxItems = 20 } = {}, depth = 0) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const clean = redactText(value);
    return clean.length > maxString ? `${clean.slice(0, maxString)}…` : clean;
  }
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return redactValue({ name: value.name, message: value.message }, { maxString, maxDepth, maxKeys, maxItems }, depth);
  if (typeof value !== 'object') return String(value).slice(0, maxString);
  if (depth >= maxDepth) return '[…]';
  const options = { maxString, maxDepth, maxKeys, maxItems };
  if (Array.isArray(value)) return value.slice(0, maxItems).map(v => redactValue(v, options, depth + 1));
  const out = {};
  for (const key of Object.keys(value).slice(0, maxKeys)) {
    out[key] = SECRET_KEY.test(key) ? '[hidden]' : redactValue(value[key], options, depth + 1);
  }
  return out;
}

module.exports = { redactText, redactValue };
