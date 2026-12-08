// Calendar days in an account's timezone (IANA name, e.g. Asia/Riyadh) without a date library: the UTC instant a
// local day starts at, and the periods of whole days a person picks on the reports (analytics, the home page,
// the Logs page). Local dates are "YYYY-MM-DD" strings, so they compare and sort as text.
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// A report reads every message of its period into memory: one year (and a leap day) at most
const MAX_RANGE_DAYS = 366;

// Building a DateTimeFormat is slow; one per timezone is enough
const formatters = new Map();
function formatter(timezone) {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    formatters.set(timezone, f);
  }
  return f;
}

function wallClock(timezone, ms) {
  const parts = {};
  for (const { type, value } of formatter(timezone).formatToParts(new Date(ms))) parts[type] = value;
  return parts;
}

const utcMs = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

/** How far the local clock is ahead of UTC at an instant, in ms (Asia/Riyadh: 3 hours) */
function offsetAt(timezone, ms) {
  const p = wallClock(timezone, ms);
  const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return local - Math.floor(ms / 1000) * 1000;
}

/** Local date ("YYYY-MM-DD") of an instant */
function localDate(timezone, at = new Date()) {
  const p = wallClock(timezone, +at);
  return `${p.year}-${p.month}-${p.day}`;
}

/** A real calendar date written YYYY-MM-DD (no 2026-02-30) */
function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function addDays(ymd, n) {
  return new Date(utcMs(ymd) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Days from `from` to `to`, both counted (a single day = 1) */
const dayCount = (from, to) => Math.round((utcMs(to) - utcMs(from)) / DAY_MS) + 1;

function datesBetween(from, to) {
  const dates = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return dates;
}

/**
 * The UTC instant the local day `ymd` starts at in `timezone`.
 * Local midnight read as if it were UTC, less the offset there; then re-checked with the offsets a few hours
 * either side of that guess, which differ only when a DST change falls near midnight:
 *  - a change in the early hours (most zones): the offset before it is the one at midnight;
 *  - clocks that skip midnight (Cairo, Beirut, Havana in spring): the day starts at the change itself;
 *  - clocks that show midnight twice: the day starts at the first one.
 * Either way it is the earliest candidate that already falls on that date.
 */
function startOfDay(ymd, timezone) {
  const wall = utcMs(ymd);
  const guess = wall - offsetAt(timezone, wall);
  const starts = [...new Set([offsetAt(timezone, guess - 6 * HOUR_MS), offsetAt(timezone, guess + 6 * HOUR_MS)])]
    .map(offset => wall - offset);
  const onDay = starts.filter(t => localDate(timezone, t) === ymd);
  // No candidate on that date: the day was skipped altogether (Samoa, 2011), so it "starts" at the change
  return new Date(onDay.length ? Math.min(...onDay) : Math.max(...starts));
}

const isBlank = (value) => value === undefined || value === null || value === '';
const invalid = (message) => ({ status: 400, message, code: 'INVALID_DATE_RANGE' });

function checkDate(name, value) {
  if (!isValidDate(value)) throw invalid(`${name} must be a real date written YYYY-MM-DD (got "${String(value).slice(0, 20)}")`);
}

/**
 * A report period of whole local days a person picked: from / to ("YYYY-MM-DD", both included) in the account's
 * timezone. null when neither is given, so the report keeps its preset; bad input throws a 400.
 * It runs from the midnight that starts `from` to the end of `to`, or to now when `to` is today (a `to` after today
 * is read as today: there is nothing to count yet). The period before it, for the % changes, is as long and ends
 * where this one starts.
 * Returns { custom, from, to, days, dates, start, end, prevStart } (dates: every local date, oldest first).
 */
function dayRange({ from, to } = {}, timezone, { now = new Date(), maxDays = MAX_RANGE_DAYS } = {}) {
  if (isBlank(from) && isBlank(to)) return null;
  if (isBlank(from) || isBlank(to)) throw invalid('Send both from and to (YYYY-MM-DD), or neither');
  checkDate('from', from);
  checkDate('to', to);
  if (from > to) throw invalid('from must be on or before to');
  if (dayCount(from, to) > maxDays) throw invalid(`The period can be at most ${maxDays} days`);
  const today = localDate(timezone, now);
  if (from > today) throw invalid(`from cannot be in the future (today is ${today} in ${timezone})`);

  const last = to > today ? today : to;
  const days = dayCount(from, last);
  const start = startOfDay(from, timezone);
  const dayAfter = startOfDay(addDays(last, 1), timezone);
  const end = new Date(Math.min(dayAfter.getTime(), now.getTime()));
  // Whole days compare with whole days; a period that is still running compares with as much time before it
  const prevStart = end < dayAfter ? new Date(start.getTime() - (end - start)) : startOfDay(addDays(from, -days), timezone);
  return { custom: true, from, to: last, days, dates: datesBetween(from, last), start, end, prevStart };
}

/**
 * createdAt filter for a list narrowed by day (the Logs page): from and / or to, local dates, both included.
 * null when neither is given; bad input throws a 400.
 */
function dayFilter({ from, to } = {}, timezone) {
  const hasFrom = !isBlank(from);
  const hasTo = !isBlank(to);
  if (!hasFrom && !hasTo) return null;
  if (hasFrom) checkDate('from', from);
  if (hasTo) checkDate('to', to);
  if (hasFrom && hasTo && from > to) throw invalid('from must be on or before to');
  return {
    ...(hasFrom && { gte: startOfDay(from, timezone) }),
    ...(hasTo && { lt: startOfDay(addDays(to, 1), timezone) })
  };
}

module.exports = {
  MAX_RANGE_DAYS,
  offsetAt,
  localDate,
  isValidDate,
  addDays,
  dayCount,
  datesBetween,
  startOfDay,
  dayRange,
  dayFilter
};
