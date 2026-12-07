// Who the customer is in the business's own system (an ERP, an app, a customer portal), passed with their
// messages the same way on the two channels a business builds into its own product:
//   - the website widget, signed in the page (window.WakeelChatUser, with a hash made on the business's server)
//   - the API channel, sent by the business's server with its API key (no hash: the key already proves it)
// The team sees these details in Live Chat, and the webhooks carry them back. Pure functions.
//
//   id          required  the customer's id in the business's system, 1–128 characters
//   name        optional  the conversation's name in Live Chat (≤ 80)
//   email       optional
//   phone       optional  digits with the country code (a Saudi 05… gets 966); shown, not verified
//   attributes  optional  up to 20 more details for the team: { "company": "…", "plan": "Pro" }
//                         keys ≤ 40 letters, digits, spaces, _ or -; values text, numbers or true/false, ≤ 200
//   hash        widget    HMAC-SHA256 of the id with the widget's identity secret, in hex
const crypto = require('crypto');
const { normalizePhone } = require('../webchat/webchat.settings');

const MAX_ATTRIBUTES = 20;
const KEY_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The customer's details, checked. strict (the API channel): a wrong optional field is an error the developer
 * sees at once. Not strict (the widget, running in visitors' browsers): a wrong optional field is left out, so
 * the chat still works; only a wrong id fails.
 * @returns {{ identity: { userId, name, email, phone, attributes } | null, errors: string[] }}
 */
function normalizeIdentity(input, { strict = true } = {}) {
  const errors = [];
  if (!isPlainObject(input)) return { identity: null, errors: ['user must be an object with at least an id'] };

  const rawId = typeof input.id === 'number' && Number.isFinite(input.id) ? String(input.id) : input.id;
  const userId = typeof rawId === 'string' ? rawId.trim() : '';
  if (!userId) return { identity: null, errors: ['user.id is required: the customer\'s id in your system'] };
  if (userId.length > 128 || CONTROL_RE.test(userId)) return { identity: null, errors: ['user.id must be 1 to 128 characters, without line breaks'] };

  const identity = { userId, name: null, email: null, phone: null, attributes: {} };
  const fail = (message) => { if (strict) errors.push(message); };

  if (input.name != null && input.name !== '') {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 80 || CONTROL_RE.test(name)) fail('user.name must be text of at most 80 characters');
    else identity.name = name;
  }
  if (input.email != null && input.email !== '') {
    const email = typeof input.email === 'string' ? input.email.trim() : '';
    if (email.length > 120 || !EMAIL_RE.test(email)) fail('user.email is not an email address');
    else identity.email = email;
  }
  if (input.phone != null && input.phone !== '') {
    const phone = typeof input.phone === 'string' || typeof input.phone === 'number' ? normalizePhone(input.phone) : null;
    if (!phone) fail('user.phone must be a mobile number with the country code, e.g. 966500000000');
    else identity.phone = phone;
  }
  if (input.attributes != null) {
    if (!isPlainObject(input.attributes)) fail('user.attributes must be an object of key → value');
    else {
      const entries = Object.entries(input.attributes);
      if (entries.length > MAX_ATTRIBUTES) fail(`user.attributes may have at most ${MAX_ATTRIBUTES} keys`);
      for (const [rawKey, value] of entries.slice(0, MAX_ATTRIBUTES)) {
        const key = String(rawKey).trim();
        if (!KEY_RE.test(key)) { fail(`user.attributes key "${String(rawKey).slice(0, 40)}": up to 40 letters, digits, spaces, _ or -`); continue; }
        if (value === null || value === undefined || value === '') continue;
        if (!['string', 'number', 'boolean'].includes(typeof value) || (typeof value === 'number' && !Number.isFinite(value))) {
          fail(`user.attributes.${key} must be text, a number or true/false`);
          continue;
        }
        const text = String(value).trim();
        if (text.length > 200 || CONTROL_RE.test(text.replace(/[\n\t]/g, ' '))) { fail(`user.attributes.${key} must be at most 200 characters`); continue; }
        identity.attributes[key] = typeof value === 'string' ? text : value;
      }
    }
  }
  return { identity: errors.length ? null : identity, errors };
}

/** The hash the business's server makes for a user id: HMAC-SHA256(secret, id), hex */
const identityHash = (secret, userId) => crypto.createHmac('sha256', String(secret)).update(String(userId)).digest('hex');

/** Does the page's hash match the user id? Compared in constant time; upper-case hex is accepted */
function hashMatches(secret, userId, hash) {
  if (!secret || typeof hash !== 'string' || !/^[0-9a-f]{64}$/i.test(hash.trim())) return false;
  const expected = Buffer.from(identityHash(secret, userId), 'hex');
  const given = Buffer.from(hash.trim().toLowerCase(), 'hex');
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** What the conversation keeps (ChatThread.contactInfo): shown to the team, sent in the webhooks */
function identityInfo(identity) {
  return {
    userId: identity.userId,
    email: identity.email,
    phone: identity.phone,
    attributes: Object.keys(identity.attributes || {}).length ? identity.attributes : null,
    verified: true
  };
}

module.exports = { normalizeIdentity, identityHash, hashMatches, identityInfo, MAX_ATTRIBUTES };
