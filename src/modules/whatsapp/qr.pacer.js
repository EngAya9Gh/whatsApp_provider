// Every message a QR number sends passes here, in the sessions process that holds the sockets (API, OTP,
// templates, campaigns, keyword auto-replies): one message at a time per number, a random 3–8 s apart, and at
// most a number of messages a day, which grows over the first two weeks of a newly linked phone (warm-up).
// WhatsApp bans numbers that send like a machine: several in the same second, at a fixed pace, or hundreds on
// their first day. Decided 2026-12-08 after a customer's number was banned. The values below are the defaults
// (env); the admin can set an account's own (Admin → account → Plan & access: customFeatures.qrSafety).
const { AsyncLocalStorage } = require('async_hooks');
const logger = require('../../utils/logger');

const num = (name, fallback) => {
  const v = Number(process.env[name]);
  return process.env[name] !== undefined && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : fallback;
};

const GAP_MIN_MS = num('QR_GAP_MIN_MS', 3000);
const GAP_MAX_MS = Math.max(GAP_MIN_MS, num('QR_GAP_MAX_MS', 8000));
const DAILY_LIMIT = num('QR_DAILY_LIMIT', 1000); // per number; 0 = no daily limit
const WARMUP_START = Math.max(1, num('QR_WARMUP_START', 50));
const WARMUP_DAYS = num('QR_WARMUP_DAYS', 14);
const DEFAULTS = { dailyLimit: DAILY_LIMIT, gapMinMs: GAP_MIN_MS, gapMaxMs: GAP_MAX_MS, warmup: true };
// What the admin may set for an account (seconds for the gaps)
const BOUNDS = { dailyLimit: [0, 100000], gapMin: [1, 300], gapMax: [1, 600] };
// An admin's change reaches the sessions process within this time
const SETTINGS_TTL_MS = 60000;
// A caller waiting longer is refused at once: the api's call on the sessions process gives up after 60 s
// (session.rpc.js), and a message that went out after the caller was told it failed would be sent twice
const MAX_WAIT_MS = num('QR_MAX_WAIT_MS', 45000);
// The "day" of the daily limit, and the hour a campaign that reached it resumes the next day
const DAY_TZ = process.env.QR_DAY_TZ || 'Asia/Riyadh';
const RESUME_HOUR = 9;
// Rough length of "typing…", to tell a caller how long the line is
const TYPING_GUESS_MS = 3000;

const lanes = new Map(); // number (channel id) → { tail, waiting, nextAt }
const patience = new AsyncLocalStorage();
const linkedAt = new Map(); // number → when its phone was linked (null: before the warm-up existed)
const accounts = new Map(); // account id → { at, settings }

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const between = (min, max) => min + Math.random() * (max - min);

function laneOf(channelId) {
  let lane = lanes.get(channelId);
  if (!lane) {
    lane = { tail: Promise.resolve(), waiting: 0, nextAt: 0 };
    lanes.set(channelId, lane);
  }
  return lane;
}

/** The number's phone was linked at `at` (a Date), or long ago (null): sets its warm-up */
function setLinkedAt(channelId, at) {
  linkedAt.set(String(channelId), at ? new Date(at) : null);
}

const whole = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.floor(Number(v)));
const within = (v, [min, max]) => (v === null ? null : Math.min(max, Math.max(min, v)));

/**
 * The admin's values for an account, cleaned for saving: { dailyLimit, gapMin, gapMax (seconds), warmup }, only
 * those set (empty = the default). undefined when none is set.
 */
function cleanSettings(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const out = {};
  const dailyLimit = within(whole(raw.dailyLimit), BOUNDS.dailyLimit);
  if (dailyLimit !== null) out.dailyLimit = dailyLimit;
  const gapMin = within(whole(raw.gapMin), BOUNDS.gapMin);
  let gapMax = within(whole(raw.gapMax), BOUNDS.gapMax);
  if (gapMin !== null) out.gapMin = gapMin;
  if (gapMax !== null) out.gapMax = gapMin !== null ? Math.max(gapMin, gapMax) : gapMax;
  if (raw.warmup === false) out.warmup = false;
  return Object.keys(out).length ? out : undefined;
}

/** An account's settings: the admin's values (cleanSettings) over the defaults */
function settingsFrom(raw) {
  const s = cleanSettings(raw) || {};
  const gapMinMs = s.gapMin !== undefined ? s.gapMin * 1000 : GAP_MIN_MS;
  // Only the shortest gap set: the longest keeps the default spread above it
  const gapMaxMs = s.gapMax !== undefined ? s.gapMax * 1000 : Math.max(GAP_MAX_MS, gapMinMs + (GAP_MAX_MS - GAP_MIN_MS));
  return {
    dailyLimit: s.dailyLimit !== undefined ? s.dailyLimit : DAILY_LIMIT,
    gapMinMs,
    gapMaxMs: Math.max(gapMinMs, gapMaxMs),
    warmup: s.warmup !== false
  };
}

let loadAccountSettings = async (tenantId) => {
  const row = await require('../../config/prisma').tenant.findUnique({ where: { id: tenantId }, select: { customFeatures: true } });
  return row?.customFeatures?.qrSafety || null;
};

/** The account's settings, read again after SETTINGS_TTL_MS (the defaults when the account is unknown) */
async function settingsOf(tenantId) {
  if (!tenantId) return DEFAULTS;
  const id = String(tenantId);
  const hit = accounts.get(id);
  if (hit && Date.now() - hit.at < SETTINGS_TTL_MS) return hit.settings;
  let settings;
  try {
    settings = settingsFrom(await loadAccountSettings(id));
  } catch (err) {
    logger.warn(`[QrPacer] Could not read the settings of account ${id}: ${err.message}`);
    settings = hit ? hit.settings : DEFAULTS;
  }
  if (accounts.size > 10000) accounts.clear();
  accounts.set(id, { at: Date.now(), settings });
  return settings;
}

/**
 * Messages a day for a number linked `ageDays` ago: the account's daily limit, reached over WARMUP_DAYS from
 * WARMUP_START (or at once when the account's warm-up is off)
 */
function dailyLimitFor(ageDays, settings = DEFAULTS) {
  const full = settings.dailyLimit;
  if (!full) return Infinity;
  const start = Math.min(WARMUP_START, full);
  if (!settings.warmup || !Number.isFinite(ageDays) || ageDays >= WARMUP_DAYS || start >= full) return full;
  const day = Math.max(0, Math.floor(ageDays));
  return Math.min(full, Math.round(start * (full / start) ** (day / WARMUP_DAYS)));
}

const ageOf = (at, now = Date.now()) => (at ? (now - new Date(at).getTime()) / 86400000 : Infinity);

/** A number's limit today, its phone linked at `at` (null/undefined: long ago) */
function limitFor(at, settings = DEFAULTS, now = Date.now()) {
  return dailyLimitFor(ageOf(at, now), settings);
}

/** Day of the warm-up a number is on (1 = the day its phone was linked), or null when it is not warming up */
function warmupDayOf(at, settings = DEFAULTS, now = Date.now()) {
  const age = ageOf(at, now);
  return settings.warmup && settings.dailyLimit && Number.isFinite(age) && age < WARMUP_DAYS ? Math.floor(Math.max(0, age)) + 1 : null;
}

function limitOf(channelId, settings = DEFAULTS, now = Date.now()) {
  return limitFor(linkedAt.get(String(channelId)), settings, now);
}

/** The local date (YYYY-MM-DD) in DAY_TZ, and that zone's offset from UTC in ms, at `ms` */
function zoned(ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: DAY_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return { day: `${parts.year}-${parts.month}-${parts.day}`, offset: asUtc - Math.floor(ms / 1000) * 1000 };
}

/** When a campaign that reached the limit sends again: RESUME_HOUR tomorrow (DAY_TZ), plus up to an hour */
function resumeTime(now = Date.now()) {
  const { day, offset } = zoned(now);
  const [y, m, d] = day.split('-').map(Number);
  const localResume = Date.UTC(y, m - 1, d + 1, RESUME_HOUR);
  return localResume - offset + Math.floor(Math.random() * 3600000);
}

const redis = () => require('../../config/redis').redisClient;
const counterKey = (channelId, now = Date.now()) => `qr:sent:${channelId}:${zoned(now).day}`;

/** Messages the number sent today; null when Redis cannot tell (then nothing is refused) */
async function sentToday(channelId) {
  try {
    const v = await redis().get(counterKey(channelId));
    return Number(v) || 0;
  } catch (err) {
    logger.warn(`[QrPacer] Could not read the daily count of number ${channelId}: ${err.message}`);
    return null;
  }
}

async function countSent(channelId) {
  try {
    const key = counterKey(channelId);
    await redis().multi().incr(key).expire(key, 2 * 86400).exec();
  } catch (err) {
    logger.warn(`[QrPacer] Could not count a message of number ${channelId}: ${err.message}`);
  }
}

const busyError = (seconds) => ({
  status: 429,
  code: 'QR_NUMBER_BUSY',
  message: `This QR number already has messages waiting to go out one by one (anti-ban). Try again in about ${seconds} seconds.`
});
const limitError = (limit) => ({
  status: 429,
  code: 'QR_DAILY_LIMIT',
  message: `This QR number reached its limit of ${limit} messages today (anti-ban: a newly linked number starts lower and grows over two weeks). It can send again tomorrow.`
});

/** Runs fn with sends that wait however long their number's line is: a campaign, where nobody waits for the answer */
function patiently(fn) {
  return patience.run(true, fn);
}

/**
 * Runs `send` (one message) in the number's turn: after the messages before it, at least a random gap after
 * the last one, and only while the number is under its daily limit (tenantId: the number's account, whose own
 * settings apply). A caller who would wait longer than maxWaitMs is refused at once (429 QR_NUMBER_BUSY),
 * unless inside patiently().
 */
async function run(channelId, send, { tenantId = null, maxWaitMs = patience.getStore() ? Infinity : MAX_WAIT_MS } = {}) {
  const id = String(channelId);
  const settings = await settingsOf(tenantId);
  const lane = laneOf(id);
  const slotMs = (settings.gapMinMs + settings.gapMaxMs) / 2 + TYPING_GUESS_MS;
  const ahead = Math.max(0, lane.nextAt - Date.now()) + lane.waiting * slotMs;
  if (ahead > maxWaitMs) throw busyError(Math.ceil(ahead / 1000));

  lane.waiting++;
  const before = lane.tail;
  let release;
  lane.tail = new Promise(resolve => { release = resolve; });
  let inTurn = false;
  let attempted = false;
  try {
    await before;
    const wait = lane.nextAt - Date.now();
    if (wait > 0) await sleep(wait);
    lane.waiting--;
    inTurn = true;

    const limit = limitOf(id, settings);
    if (Number.isFinite(limit)) {
      const today = await sentToday(id);
      if (today !== null && today >= limit) throw limitError(limit);
    }
    attempted = true;
    const result = await send();
    await countSent(id);
    return result;
  } finally {
    if (!inTurn) lane.waiting--;
    // The next message waits a fresh random gap after this one (also after a failed attempt: it reached WhatsApp)
    if (attempted) lane.nextAt = Date.now() + between(settings.gapMinMs, settings.gapMaxMs);
    release();
    if (!lane.waiting && lanes.size > 1000) lanes.delete(id);
  }
}

/** How long "typing…" shows before a message: about a person's typing of that text, never the same twice */
function typingMs(text = '') {
  const length = String(text || '').length;
  return Math.round(Math.min(6000, Math.max(1200, 1000 + length * 35)) * between(0.8, 1.2));
}

/** Tests: forget every line, warm-up and account; `loader` reads an account's admin values instead of the database */
function reset({ loader } = {}) {
  lanes.clear();
  linkedAt.clear();
  accounts.clear();
  if (loader) loadAccountSettings = loader;
}

module.exports = {
  run, patiently, typingMs, setLinkedAt, dailyLimitFor, limitFor, limitOf, warmupDayOf, resumeTime, sentToday, reset,
  cleanSettings, settingsFrom, settingsOf,
  DEFAULTS, BOUNDS, WARMUP_START, WARMUP_DAYS, MAX_WAIT_MS
};
