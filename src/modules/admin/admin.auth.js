// Signing in to the admin dashboard, changing its password, and the guard of every admin route.
//
// The admin account is the email ADMIN_EMAIL (env). Its password, the first one found of:
//   1. set from the admin dashboard («كلمة المرور») or on the server with scripts/admin/set-password.js: a bcrypt
//      hash in the admins table, on the row of ADMIN_EMAIL that has password_changed_at (rows without it, such
//      as the seed's, are ignored);
//   2. ADMIN_PASSWORD_HASH (env, a bcrypt hash);
//   3. nothing set: the old default password, which can only choose a new password (every other admin route
//      answers 403 PASSWORD_CHANGE_REQUIRED).
//
// An admin token says it is one (audience "wakeel-admin", role ADMIN), lasts 8 hours, and carries the version
// of the password it was opened with ("pv"): a new password ends every session opened with the old one. The
// customers' tokens have no audience, so none of them opens the admin routes, not even an employee whose role
// in their company is ADMIN.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { RateLimiterMemory, RateLimiterRedis } = require('rate-limiter-flexible');
const config = require('../../config/env');
const logger = require('../../utils/logger');
const prisma = require('../../config/prisma');

const AUDIENCE = 'wakeel-admin';
const TOKEN_TTL = '8h';
const BCRYPT_COST = 12;
const MIN_LENGTH = 12;
const MAX_BYTES = 72; // bcrypt ignores what comes after 72 bytes: longer passwords are refused, not cut
const DEFAULT_PASSWORD = 'admin123456'; // the very first sign-in only (case 3 above)
const CACHE_MS = 10 * 1000;
// Wrong passwords: 10 per 15 minutes from one address for the admin email, then 15 minutes' wait
const LIMIT = { points: 10, duration: 15 * 60, blockDuration: 15 * 60 };
// A hash to compare with when the email is wrong, so a wrong email takes as long as a wrong password
const DUMMY_HASH = bcrypt.hashSync('not-the-admin-password', 10);

const adminEmail = () => String(process.env.ADMIN_EMAIL || 'admin@wakeel.tech').trim().toLowerCase();
const versionOf = (hash) => crypto.createHash('sha256').update(String(hash || 'default')).digest('hex').slice(0, 16);
const fail = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });

let cached = null; // { at, account }

/** The admin account now: { email, hash (null: the default password), source db|env|default, changedAt, pv } */
async function account({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.account;
  const email = adminEmail();
  const row = await prisma.admin.findUnique({ where: { email }, select: { passwordHash: true, passwordChangedAt: true } });
  let result;
  if (row?.passwordChangedAt && row.passwordHash) {
    result = { email, hash: row.passwordHash, source: 'db', changedAt: row.passwordChangedAt };
  } else if (process.env.ADMIN_PASSWORD_HASH) {
    result = { email, hash: process.env.ADMIN_PASSWORD_HASH, source: 'env', changedAt: null };
  } else {
    result = { email, hash: null, source: 'default', changedAt: null };
  }
  result.pv = versionOf(result.hash);
  cached = { at: Date.now(), account: result };
  return result;
}

const forget = () => { cached = null; };

async function passwordMatches(acc, password) {
  if (typeof password !== 'string' || !password) return false;
  if (!acc.hash) {
    // Same work as a real check, then the default password
    await bcrypt.compare(password, DUMMY_HASH);
    return password === DEFAULT_PASSWORD;
  }
  return bcrypt.compare(password, acc.hash).catch(() => false);
}

function issueToken(acc) {
  const mustChange = acc.source === 'default';
  return jwt.sign({ role: 'ADMIN', email: acc.email, pv: acc.pv, ...(mustChange && { mustChange: true }) }, config.jwt.secret, {
    audience: AUDIENCE,
    subject: 'admin',
    expiresIn: TOKEN_TTL
  });
}

const session = (acc) => ({ token: issueToken(acc), email: acc.email, role: 'ADMIN', mustChange: acc.source === 'default' });

// Redis when it is up (the limit holds across restarts), this process's memory otherwise: never no limit at all
let memoryLimiter = null;
let redisLimiter = null;
function limiter() {
  memoryLimiter = memoryLimiter || new RateLimiterMemory({ keyPrefix: 'admin-login', ...LIMIT });
  const { redisClient } = require('../../config/redis');
  if (redisClient.status !== 'ready') return memoryLimiter;
  redisLimiter = redisLimiter || new RateLimiterRedis({ storeClient: redisClient, keyPrefix: 'admin-login', insuranceLimiter: memoryLimiter, ...LIMIT });
  return redisLimiter;
}

/** The address the request came from: behind nginx, the last address nginx added (the client cannot forge it) */
function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  return forwarded[forwarded.length - 1] || req.ip || 'unknown';
}

/** Sign in: { token, email, role, mustChange }. 401 for a wrong email or password, 429 after too many */
async function login(email, password, { ip = 'unknown' } = {}) {
  const given = String(email || '').trim().toLowerCase();
  const key = `${ip}|${given}`;
  const limit = limiter();
  const state = await limit.get(key).catch(() => null);
  if (state && state.consumedPoints >= LIMIT.points) {
    throw fail(429, 'TOO_MANY_ATTEMPTS', 'Too many sign-in attempts. Try again later.', { retryAfter: Math.ceil(state.msBeforeNext / 1000) });
  }

  const acc = await account({ fresh: true });
  const ok = given === acc.email ? await passwordMatches(acc, password) : (await bcrypt.compare(String(password || ''), DUMMY_HASH), false);
  if (!ok) {
    await limit.consume(key).catch(() => {});
    logger.warn(`[Admin] Failed sign-in for ${given || '(no email)'} from ${ip}`);
    throw fail(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
  }
  await limit.delete(key).catch(() => {});
  logger.info(`[Admin] Signed in from ${ip}${acc.source === 'default' ? ' with the default password: a new password is required' : ''}`);
  return session(acc);
}

function validateNewPassword(password, acc) {
  if (typeof password !== 'string' || password.length < MIN_LENGTH) {
    throw fail(400, 'PASSWORD_TOO_SHORT', `The new password must have at least ${MIN_LENGTH} characters`);
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_BYTES) throw fail(400, 'PASSWORD_TOO_LONG', `The new password must fit in ${MAX_BYTES} bytes`);
  const lower = password.toLowerCase();
  if (password === DEFAULT_PASSWORD || /^(.)\1+$/.test(password) || /^(0123456789|1234567890|password|qwerty)/.test(lower) || lower.includes(acc.email.split('@')[0])) {
    throw fail(400, 'PASSWORD_TOO_WEAK', 'The new password is too easy to guess');
  }
}

/**
 * A new admin password (the current one is required). Saved as a bcrypt hash; every other session ends.
 * Answers a new session for the caller.
 */
async function changePassword(currentPassword, newPassword, { ip = 'unknown' } = {}) {
  const acc = await account({ fresh: true });
  const key = `${ip}|${acc.email}|change`;
  const limit = limiter();
  const state = await limit.get(key).catch(() => null);
  if (state && state.consumedPoints >= LIMIT.points) throw fail(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again later.');
  if (!(await passwordMatches(acc, currentPassword))) {
    await limit.consume(key).catch(() => {});
    throw fail(400, 'WRONG_PASSWORD', 'The current password is wrong');
  }
  validateNewPassword(newPassword, acc);
  if (acc.hash && await bcrypt.compare(newPassword, acc.hash)) throw fail(400, 'SAME_PASSWORD', 'The new password is the current one');
  const saved = await setPassword(newPassword);
  logger.info(`[Admin] Password changed from ${ip}: other admin sessions are ended`);
  return session(saved);
}

/** Saves a password for ADMIN_EMAIL (the dashboard, and scripts/admin/set-password.js) and answers the account */
async function setPassword(password) {
  const email = adminEmail();
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  const now = new Date();
  await prisma.admin.upsert({
    where: { email },
    create: { email, passwordHash, passwordChangedAt: now },
    update: { passwordHash, passwordChangedAt: now }
  });
  forget();
  return account({ fresh: true });
}

const bearer = (req) => {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
};

/**
 * The guard of the admin routes. allowPending: the routes a session opened with the default password may use
 * (who am I, change the password); every other route asks for the new password first.
 */
function guard({ allowPending = false } = {}) {
  return async (req, res, next) => {
    const token = bearer(req);
    if (!token) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    let decoded;
    try {
      decoded = jwt.verify(token, config.jwt.secret, { audience: AUDIENCE });
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token', code: 'INVALID_TOKEN' });
    }
    if (decoded.role !== 'ADMIN' || decoded.sub !== 'admin') return res.status(403).json({ error: 'Forbidden: Admin access required', code: 'FORBIDDEN' });
    let acc;
    try {
      acc = await account();
    } catch (err) {
      logger.error(`[Admin] Account not read: ${err.message}`);
      return res.status(503).json({ error: 'Admin sign-in is unavailable right now', code: 'UNAVAILABLE' });
    }
    // Opened with another password, or for another email: that session has ended
    if (decoded.pv !== acc.pv || decoded.email !== acc.email) return res.status(401).json({ error: 'Session ended: sign in again', code: 'SESSION_ENDED' });
    if (acc.source === 'default' && !allowPending) {
      return res.status(403).json({ error: 'Choose a new admin password first', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    req.admin = { role: 'ADMIN', email: acc.email, mustChange: acc.source === 'default' };
    next();
  };
}

const adminAuth = guard();
const adminAuthPending = guard({ allowPending: true });

/** For the dashboard: who is signed in, where the password comes from, when it was last changed */
async function me() {
  const acc = await account();
  return { email: acc.email, mustChange: acc.source === 'default', passwordSource: acc.source, passwordChangedAt: acc.changedAt, minLength: MIN_LENGTH };
}

module.exports = { login, changePassword, setPassword, adminAuth, adminAuthPending, me, clientIp, issueToken, account, forget, AUDIENCE, MIN_LENGTH };
