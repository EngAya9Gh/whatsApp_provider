// Signing of Wakeel's webhook calls, in the same scheme as Stripe's:
//
//   X-Wakeel-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
//
// While a rotated secret is still valid there are two v1 values (new secret first). The receiver computes
// the HMAC of "<t>.<raw body>" with its secret, compares it in constant time with any v1, and refuses a
// timestamp older than a few minutes (replays). /api/docs shows the same check in Node, PHP and Python.
const crypto = require('crypto');

const SIGNATURE_HEADER = 'X-Wakeel-Signature';
const DEFAULT_TOLERANCE_SEC = 300;

/** A new signing secret: "wsec_" + 32 random bytes (base64url) */
const generateSecret = () => `wsec_${crypto.randomBytes(32).toString('base64url')}`;

const computeSignature = (secret, timestamp, body) =>
  crypto.createHmac('sha256', String(secret)).update(`${timestamp}.${body}`).digest('hex');

/** Header value for a body signed with one or more secrets */
function signatureHeader(secrets, body, timestamp = Math.floor(Date.now() / 1000)) {
  const list = (Array.isArray(secrets) ? secrets : [secrets]).filter(Boolean);
  return [`t=${timestamp}`, ...list.map(s => `v1=${computeSignature(s, timestamp, body)}`)].join(',');
}

/** { t, v1: [..] } from a header value; null when it is not one */
function parseSignatureHeader(header) {
  const out = { t: null, v1: [] };
  for (const part of String(header || '').split(',')) {
    const [k, v] = part.trim().split('=');
    if (k === 't' && /^\d+$/.test(v || '')) out.t = Number(v);
    else if (k === 'v1' && /^[0-9a-f]{64}$/.test(v || '')) out.v1.push(v);
  }
  return out.t !== null && out.v1.length ? out : null;
}

/**
 * Whether a received body was signed with `secret` within the tolerance. `body` must be the raw text as
 * received (not JSON re-serialised).
 */
function verifySignature(header, body, secret, { toleranceSec = DEFAULT_TOLERANCE_SEC, now = Date.now() } = {}) {
  const parsed = parseSignatureHeader(header);
  if (!parsed || !secret) return false;
  if (Math.abs(Math.floor(now / 1000) - parsed.t) > toleranceSec) return false;
  const expected = Buffer.from(computeSignature(secret, parsed.t, body), 'hex');
  return parsed.v1.some(v => {
    const given = Buffer.from(v, 'hex');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

module.exports = { SIGNATURE_HEADER, DEFAULT_TOLERANCE_SEC, generateSecret, computeSignature, signatureHeader, parseSignatureHeader, verifySignature };
