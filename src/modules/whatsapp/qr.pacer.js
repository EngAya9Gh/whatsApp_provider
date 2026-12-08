// Every message a QR number sends passes here, in the sessions process that holds the sockets (API, OTP,
// templates, campaigns, keyword auto-replies): one message at a time per number, a random 3–8 s apart, and at
// most a number of messages a day, which grows over the first two weeks of a newly linked phone (warm-up).
// WhatsApp bans numbers that send like a machine: several in the same second, at a fixed pace, or hundreds on
// their first day. Decided 2026-12-08 after a customer's number was banned; the values can be tuned by env.
const { AsyncLocalStorage } = require('async_hooks');
const logger = require('../../utils/logger');

const num = (name, fallback) => {
  const v = Number(process.env[name]);
  return process.env[name] !== undefined && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : fallback;
};

const GAP_MIN_MS = num('QR_GAP_MIN_MS', 3000);
const GAP_MAX_MS = Math.max(GAP_MIN_MS, num('QR_GAP_MAX_MS', 8000));
const DAILY_LIMIT = num('QR_DAILY_LIMIT', 1000); // 0 = no daily limit
const WARMUP_START = Math.max(1, num('QR_WARMUP_START', 50));
const WARMUP_DAYS = num('QR_WARMUP_DAYS', 14);
// A caller waiting longer is refused at once: the api's call on the sessions process gives up after 60 s
// (session.rpc.js), and a message that went out after the caller was told it failed would be sent twice
const MAX_WAIT_MS = num('QR_MAX_WAIT_MS', 45000);
// The "day" of the daily limit, and the hour a campaign that reached it resumes the next day
const DAY_TZ = process.env.QR_DAY_TZ || 'Asia/Riyadh';
const RESUME_HOUR = 9;
// Rough length of one message's turn (typing + gap), to tell a caller how long the line is
const SLOT_MS = (GAP_MIN_MS + GAP_MAX_MS) / 2 + 3000;

const lanes = new Map(); // number (channel id) → { tail, waiting, nextAt }
const patience = new AsyncLocalStorage();
const linkedAt = new Map(); // number → when its phone was linked (null: before the warm-up existed)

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

/** Messages a day for a number linked `ageDays` ago: WARMUP_START on day 0, growing to DAILY_LIMIT on day WARMUP_DAYS */
function dailyLimitFor(ageDays) {
  if (!DAILY_LIMIT) return Infinity;
  if (!Number.isFinite(ageDays) || ageDays >= WARMUP_DAYS || WARMUP_START >= DAILY_LIMIT) return DAILY_LIMIT;
  const day = Math.max(0, Math.floor(ageDays));
  return Math.min(DAILY_LIMIT, Math.round(WARMUP_START * (DAILY_LIMIT / WARMUP_START) ** (day / WARMUP_DAYS)));
}

function limitOf(channelId, now = Date.now()) {
  const at = linkedAt.get(String(channelId));
  return dailyLimitFor(at ? (now - at.getTime()) / 86400000 : Infinity);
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
  message: `This QR number reached its limit of ${limit} messages today (anti-ban; a newly linked number starts lower and grows over two weeks). It can send again tomorrow.`
});

/** Runs fn with sends that wait however long their number's line is: a campaign, where nobody waits for the answer */
function patiently(fn) {
  return patience.run(true, fn);
}

/**
 * Runs `send` (one message) in the number's turn: after the messages before it, at least a random gap after
 * the last one, and only while the number is under its daily limit. A caller who would wait longer than
 * maxWaitMs is refused at once (429 QR_NUMBER_BUSY), unless inside patiently().
 */
async function run(channelId, send, { maxWaitMs = patience.getStore() ? Infinity : MAX_WAIT_MS } = {}) {
  const id = String(channelId);
  const lane = laneOf(id);
  const ahead = Math.max(0, lane.nextAt - Date.now()) + lane.waiting * SLOT_MS;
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

    const limit = limitOf(id);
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
    if (attempted) lane.nextAt = Date.now() + between(GAP_MIN_MS, GAP_MAX_MS);
    release();
    if (!lane.waiting && lanes.size > 1000) lanes.delete(id);
  }
}

/** How long "typing…" shows before a message: about a person's typing of that text, never the same twice */
function typingMs(text = '') {
  const length = String(text || '').length;
  return Math.round(Math.min(6000, Math.max(1200, 1000 + length * 35)) * between(0.8, 1.2));
}

/** Tests: forget every line and warm-up */
function reset() {
  lanes.clear();
  linkedAt.clear();
}

module.exports = {
  run, patiently, typingMs, setLinkedAt, dailyLimitFor, limitOf, resumeTime, sentToday, reset,
  GAP_MIN_MS, GAP_MAX_MS, DAILY_LIMIT, MAX_WAIT_MS
};
