#!/usr/bin/env node
// Many visitors chatting on the website widget at once, the way widget.js does it: each visitor writes one
// message, then asks for new messages every 3 s while the chat window is open (15 s while it is closed).
// Reports how fast the server answered those requests. See README.md. Never point it at production: the
// visitors' messages land in Live Chat as real conversations and tickets.
const crypto = require('crypto');

const env = (name, fallback) => (process.env[name] === undefined || process.env[name] === '' ? fallback : process.env[name]);
const BASE_URL = env('BASE_URL', 'http://localhost:3000').replace(/\/+$/, '');
const WIDGET_ID = env('WIDGET_ID');
const SECRET = env('SECRET'); // JWT_SECRET of that server: the script signs its visitors like the server does
const VISITORS = Number(env('VISITORS', 300));
const OPEN_SHARE = Number(env('OPEN_SHARE', 1)); // share of visitors with the chat window open (0–1)
const SECONDS = Number(env('SECONDS', 60));
const RAMP_SECONDS = Number(env('RAMP_SECONDS', 10));
const POLL_OPEN_MS = 3000;
const POLL_CLOSED_MS = 15000;

if (!WIDGET_ID || !SECRET) {
  console.error('Set WIDGET_ID (a website widget of a test account on that server) and SECRET (its JWT_SECRET).');
  process.exit(1);
}

const API = `${BASE_URL}/api/v1/webchat/public/${encodeURIComponent(WIDGET_ID)}`;
const sign = (visitorId) => crypto.createHmac('sha256', SECRET).update(`webchat:${WIDGET_ID}:${visitorId}`).digest('base64url');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const samples = { send: [], poll: [] };
const failures = {};
let stopAt = 0;

async function call(kind, visitor, method, path, body) {
  const started = performance.now();
  try {
    const res = await fetch(API + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Visitor-Id': visitor.id, 'X-Visitor-Token': visitor.token },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000)
    });
    const json = await res.json().catch(() => ({}));
    samples[kind].push(performance.now() - started);
    if (!res.ok) failures[`${kind} ${res.status}`] = (failures[`${kind} ${res.status}`] || 0) + 1;
    return json.data;
  } catch (e) {
    failures[`${kind} ${e.name}`] = (failures[`${kind} ${e.name}`] || 0) + 1;
    return null;
  }
}

async function visitor(i) {
  const id = crypto.randomBytes(12).toString('hex');
  const v = { id, token: sign(id), open: i < VISITORS * OPEN_SHARE, lastAt: null };
  await sleep(Math.random() * RAMP_SECONDS * 1000);
  await call('send', v, 'POST', '/messages', { text: `Load test question ${i}`, name: `Visitor ${i}`, pageUrl: 'https://example.com/pricing' });
  while (Date.now() < stopAt) {
    const q = `/messages?seen=${v.open ? 1 : 0}${v.lastAt ? `&after=${encodeURIComponent(v.lastAt)}` : ''}`;
    const data = await call('poll', v, 'GET', q);
    const last = data?.messages?.[data.messages.length - 1];
    if (last) v.lastAt = last.at;
    await sleep((v.open ? POLL_OPEN_MS : POLL_CLOSED_MS) * (0.9 + Math.random() * 0.2));
  }
}

const pct = (sorted, p) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]) : 0);
function line(kind, seconds) {
  const s = samples[kind].slice().sort((a, b) => a - b);
  return { requests: s.length, 'per second': Math.round(s.length / seconds), p50: pct(s, 0.5), p95: pct(s, 0.95), p99: pct(s, 0.99), max: Math.round(s[s.length - 1] || 0) };
}

(async () => {
  const open = Math.round(VISITORS * OPEN_SHARE);
  const expected = Math.round(open * 1000 / POLL_OPEN_MS + (VISITORS - open) * 1000 / POLL_CLOSED_MS);
  console.log(`${VISITORS} visitors (${open} with the window open) for ${SECONDS} s → about ${expected} requests/s once all have joined`);
  const started = Date.now();
  stopAt = started + (RAMP_SECONDS + SECONDS) * 1000;
  await Promise.all(Array.from({ length: VISITORS }, (_, i) => visitor(i)));
  // Visitors join during the ramp, so on average they polled for half of it
  const pollSeconds = (Date.now() - started) / 1000 - RAMP_SECONDS / 2;
  console.table({ 'first message': line('send', RAMP_SECONDS), 'new messages?': line('poll', pollSeconds) });
  console.log(Object.keys(failures).length ? { failures } : 'no failures');
})();
