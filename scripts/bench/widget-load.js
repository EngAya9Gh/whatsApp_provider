#!/usr/bin/env node
// Many visitors chatting on the website widget at once, the way widget.js does it, while "the team" replies
// to some of them. Reports how fast the server answered, how many requests per second it took, and how long a
// team reply took to reach the visitor's screen. See README.md. Never point it at production: the visitors'
// messages land in Live Chat as real conversations and tickets.
//
// MODE=long (today's widget.js): an open chat keeps one request waiting on the server (up to 25 s) and gets
// the next message the moment it is saved; a closed chat asks every 15 s.
// MODE=short (the widget before long polling): an open chat asks every 3 s, a closed one every 15 s.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const env = (name, fallback) => (process.env[name] === undefined || process.env[name] === '' ? fallback : process.env[name]);
const BASE_URL = env('BASE_URL', 'http://localhost:3000').replace(/\/+$/, '');
const WIDGET_ID = env('WIDGET_ID');
const SECRET = env('SECRET'); // JWT_SECRET of that server: the script signs its visitors (and the team) like the server does
const TENANT_ID = env('TENANT_ID'); // the widget's account: needed for the team replies
const MODE = env('MODE', 'long');
const VISITORS = Number(env('VISITORS', 300));
const OPEN_SHARE = Number(env('OPEN_SHARE', 1)); // share of visitors with the chat window open (0–1)
const SECONDS = Number(env('SECONDS', 60));
const RAMP_SECONDS = Number(env('RAMP_SECONDS', 10));
const REPLIES_PER_SECOND = Number(env('REPLIES_PER_SECOND', 5)); // team replies to random open chats (0 = none)
const POLL_OPEN_MS = 3000;
const POLL_CLOSED_MS = 15000;
const REQUEST_TIMEOUT_MS = 40000; // longer than the server's 25 s wait
const REPLY_MARK = 'bench-reply ';

if (!WIDGET_ID || !SECRET || !['long', 'short'].includes(MODE)) {
  console.error('Set WIDGET_ID (a website widget of a test account on that server), SECRET (its JWT_SECRET) and MODE=long|short.');
  process.exit(1);
}
if (REPLIES_PER_SECOND > 0 && !TENANT_ID) {
  console.error('Set TENANT_ID (the widget\'s account) for the team replies, or REPLIES_PER_SECOND=0.');
  process.exit(1);
}

const API = `${BASE_URL}/api/v1/webchat/public/${encodeURIComponent(WIDGET_ID)}`;
const sign = (visitorId) => crypto.createHmac('sha256', SECRET).update(`webchat:${WIDGET_ID}:${visitorId}`).digest('base64url');
const teamToken = TENANT_ID ? jwt.sign({ tenantId: TENANT_ID, email: 'bench@example.test' }, SECRET, { expiresIn: '1h' }) : null;
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const samples = { send: [], poll: [], reply: [], delivered: [] };
const counts = { polls: 0, waited: 0, instant: 0 };
const failures = {};
const visitors = [];
let stopAt = 0;

const fail = (key) => { failures[key] = (failures[key] || 0) + 1; };

async function call(kind, visitor, method, path, body) {
  const started = performance.now();
  try {
    const res = await fetch(API + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Visitor-Id': visitor.id, 'X-Visitor-Token': visitor.token },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const json = await res.json().catch(() => ({}));
    const ms = performance.now() - started;
    if (kind === 'send') samples.send.push(ms);
    if (!res.ok) fail(`${kind} ${res.status}`);
    return { data: res.ok ? json.data : null, ms };
  } catch (e) {
    fail(`${kind} ${e.name}`);
    return { data: null, ms: performance.now() - started };
  }
}

/** New messages for this visitor: team replies carry the time they were sent, so we know how late they came */
function take(v, messages) {
  let fresh = false;
  for (const m of messages || []) {
    if (v.seenIds.has(m.id)) continue;
    v.seenIds.add(m.id);
    fresh = true;
    v.lastAt = m.at;
    if (m.from === 'agent' && m.text.startsWith(REPLY_MARK)) samples.delivered.push(Date.now() - Number(m.text.slice(REPLY_MARK.length)));
  }
  return fresh;
}

async function visitor(i) {
  const id = crypto.randomBytes(12).toString('hex');
  const v = { id, token: sign(id), open: i < VISITORS * OPEN_SHARE, lastAt: null, seenIds: new Set(), threadId: null };
  visitors.push(v);
  await sleep(Math.random() * RAMP_SECONDS * 1000);
  await call('send', v, 'POST', '/messages', { text: `Load test question ${i}`, name: `Visitor ${i}`, pageUrl: 'https://example.com/pricing' });
  while (Date.now() < stopAt) {
    const live = MODE === 'long' && v.open && !!v.lastAt;
    const q = `/messages?seen=${v.open ? 1 : 0}${v.lastAt ? `&after=${encodeURIComponent(v.lastAt)}` : ''}${live ? '&wait=1' : ''}`;
    const { data, ms } = await call('poll', v, 'GET', q);
    counts.polls++;
    if (!live) samples.poll.push(ms);
    const fresh = take(v, data?.messages);
    let delay;
    if (live) {
      // As widget.js: news or an answer that waited → ask again at once; an instant empty answer → pause
      const waited = ms > 1000;
      if (waited) counts.waited++; else if (!fresh) counts.instant++;
      delay = data && (fresh || waited) ? 100 : POLL_OPEN_MS;
    } else if (MODE === 'long' && v.open && fresh) {
      delay = 100; // the first answer gave the chat a last message: start waiting
    } else {
      delay = (v.open ? POLL_OPEN_MS : POLL_CLOSED_MS) * (0.9 + Math.random() * 0.2);
    }
    await sleep(delay);
  }
}

/**
 * The team's conversations of this run: visitor id → conversation id. The list is newest first, so it stops
 * once every visitor is found, instead of reading the conversations of earlier runs too (that cost would
 * land in the measured time).
 */
async function loadThreads() {
  const byVisitor = new Map(visitors.map(v => [v.id, v]));
  let missing = visitors.filter(v => !v.threadId).length;
  for (let page = 1; page < 50 && missing > 0; page++) {
    const res = await fetch(`${BASE_URL}/api/v1/chat/threads?channelId=${encodeURIComponent(WIDGET_ID)}&limit=500&page=${page}`, {
      headers: { Authorization: `Bearer ${teamToken}` }, signal: AbortSignal.timeout(30000)
    }).catch(() => null);
    const json = res && res.ok ? await res.json().catch(() => null) : null;
    if (!json) { fail('team list'); break; }
    for (const t of json.data.threads) {
      const v = byVisitor.get(String(t.contactPhone).replace(/^web:/, ''));
      if (v && !v.threadId) { v.threadId = t.id; missing--; }
    }
    if (page >= json.data.pagination.pages) break;
  }
}

/** The team replies to random open chats at a steady pace */
async function team() {
  if (!REPLIES_PER_SECOND) return;
  await sleep((RAMP_SECONDS + 3) * 1000);
  await loadThreads();
  const gap = 1000 / REPLIES_PER_SECOND;
  const pending = [];
  for (let next = Date.now(); Date.now() < stopAt - 5000; next += gap) {
    await sleep(Math.max(0, next - Date.now()));
    const open = visitors.filter(v => v.open && v.threadId);
    if (!open.length) continue;
    const v = open[Math.floor(Math.random() * open.length)];
    pending.push((async () => {
      const started = performance.now();
      const res = await fetch(`${BASE_URL}/api/v1/chat/threads/${v.threadId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${teamToken}` },
        body: JSON.stringify({ type: 'TEXT', content: `${REPLY_MARK}${Date.now()}` }),
        signal: AbortSignal.timeout(30000)
      }).catch(e => ({ ok: false, status: e.name }));
      samples.reply.push(performance.now() - started);
      if (!res.ok) fail(`team reply ${res.status}`);
    })());
  }
  await Promise.all(pending);
}

const pct = (sorted, p) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]) : 0);
function line(list, seconds) {
  const s = list.slice().sort((a, b) => a - b);
  return { count: s.length, 'per second': seconds ? Math.round(s.length / seconds) : '', p50: pct(s, 0.5), p95: pct(s, 0.95), p99: pct(s, 0.99), max: Math.round(s[s.length - 1] || 0) };
}

(async () => {
  const open = Math.round(VISITORS * OPEN_SHARE);
  console.log(`MODE=${MODE}: ${VISITORS} visitors (${open} with the window open) for ${SECONDS} s, the team replies ${REPLIES_PER_SECOND}/s`);
  const started = Date.now();
  stopAt = started + (RAMP_SECONDS + SECONDS) * 1000;
  await Promise.all([...Array.from({ length: VISITORS }, (_, i) => visitor(i)), team()]);
  // Visitors join during the ramp, so on average they asked for half of it
  const pollSeconds = (Date.now() - started) / 1000 - RAMP_SECONDS / 2;
  const table = {
    'first message (ms)': line(samples.send, RAMP_SECONDS),
    'reply reaches the visitor (ms)': line(samples.delivered),
    'team sends a reply (ms)': line(samples.reply)
  };
  if (samples.poll.length) table['short requests (ms)'] = line(samples.poll, pollSeconds);
  console.table(table);
  console.log(`requests for new messages: ${counts.polls} = ${Math.round(counts.polls / pollSeconds)}/s` +
    (MODE === 'long' ? ` (waiting requests that ended after a wait: ${counts.waited}, empty instant answers: ${counts.instant})` : ''));
  console.log(Object.keys(failures).length ? { failures } : 'no failures');
})();
