// Picked days on the reports (utils/zonedDay): local days of the account's timezone and their UTC instants across
// DST, the from / to checks, and the endpoints that take them: the home page, the Meta / QR / ticket analytics
// (exact daily rows, the period before, the daily sending average) and the Logs page (its filters, and an employee
// sees only their numbers). Prisma and the Mongo models are in-memory stand-ins: no database is needed.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { inject, fromRoot } = require('./helpers/env');
const { createFakePrisma } = require('./helpers/fakePrisma');

const zd = require(fromRoot('src/utils/zonedDay'));

const iso = (d) => d.toISOString();
const rejects400 = (fn, pattern) => assert.throws(fn, (e) => e.status === 400 && e.code === 'INVALID_DATE_RANGE' && pattern.test(e.message));

// ─── The helper ─────────────────────────────────────────────────

test('a local day starts at local midnight in UTC, also across DST and on half-hour offsets', () => {
  const cases = [
    ['2026-12-08', 'Asia/Riyadh', '2026-12-07T21:00:00.000Z'],
    ['2026-12-08', 'UTC', '2026-12-08T00:00:00.000Z'],
    ['2026-12-08', 'Asia/Kathmandu', '2026-12-07T18:15:00.000Z'], // +5:45
    // New York: the change is at 02:00, so midnight keeps the offset from before it
    ['2026-03-08', 'America/New_York', '2026-03-08T05:00:00.000Z'],
    ['2026-03-09', 'America/New_York', '2026-03-09T04:00:00.000Z'],
    ['2026-11-01', 'America/New_York', '2026-11-01T04:00:00.000Z'],
    ['2026-11-02', 'America/New_York', '2026-11-02T05:00:00.000Z'],
    // East of UTC: midnight read as UTC is already after the change, the re-check finds the offset before it
    ['2026-10-04', 'Australia/Sydney', '2026-10-03T14:00:00.000Z'],
    ['2026-10-04', 'Australia/Lord_Howe', '2026-10-03T13:30:00.000Z'], // a 30-minute change
    // Clocks that skip midnight: the day starts at the change (01:00 local)
    ['2026-04-24', 'Africa/Cairo', '2026-04-23T22:00:00.000Z'],
    ['2026-03-29', 'Asia/Beirut', '2026-03-28T22:00:00.000Z'],
    ['2026-03-08', 'America/Havana', '2026-03-08T05:00:00.000Z'],
    // Clocks that go back over midnight: the day after the repeated hour, and Havana's first of two midnights
    ['2026-10-30', 'Africa/Cairo', '2026-10-29T22:00:00.000Z'],
    ['2026-10-25', 'Asia/Beirut', '2026-10-24T22:00:00.000Z'],
    ['2026-11-01', 'America/Havana', '2026-11-01T04:00:00.000Z']
  ];
  for (const [day, tz, want] of cases) {
    const start = zd.startOfDay(day, tz);
    assert.strictEqual(iso(start), want, `${day} in ${tz}`);
    assert.strictEqual(zd.localDate(tz, start), day, `${day} in ${tz}: on the day`);
    assert.strictEqual(zd.localDate(tz, new Date(start - 1000)), zd.addDays(day, -1), `${day} in ${tz}: a second before is the day before`);
  }
});

test('every day of a year in zones with and without DST starts at the first instant of that date', () => {
  // Reference: the first minute whose local date is the day, found by bisection
  const first = (day, tz) => {
    let lo = zd.startOfDay(day, 'UTC') - 30 * 3600e3;
    let hi = lo + 60 * 3600e3;
    while (hi - lo > 60e3) {
      const mid = lo + Math.floor((hi - lo) / 120e3) * 60e3;
      if (zd.localDate(tz, mid) >= day) hi = mid; else lo = mid;
    }
    return hi;
  };
  for (const tz of ['Asia/Riyadh', 'Africa/Cairo', 'Asia/Beirut', 'Europe/London', 'America/Santiago', 'Pacific/Chatham']) {
    for (let day = '2026-01-01'; day <= '2026-12-31'; day = zd.addDays(day, 1)) {
      assert.strictEqual(zd.startOfDay(day, tz).getTime(), first(day, tz), `${day} in ${tz}`);
    }
  }
});

test('dates: only real YYYY-MM-DD dates; day arithmetic', () => {
  for (const ok of ['2026-12-08', '2024-02-29', '2026-01-01']) assert.strictEqual(zd.isValidDate(ok), true, ok);
  for (const bad of ['2026-02-29', '2026-13-01', '2026-12-32', '2026-1-5', '08/12/2026', '2026-12-08T00:00', '', null, ['2026-12-08'], 20261208]) {
    assert.strictEqual(zd.isValidDate(bad), false, String(bad));
  }
  assert.strictEqual(zd.addDays('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(zd.addDays('2024-03-01', -1), '2024-02-29');
  assert.strictEqual(zd.dayCount('2026-12-08', '2026-12-08'), 1);
  assert.strictEqual(zd.dayCount('2026-01-01', '2026-12-31'), 365);
  assert.deepStrictEqual(zd.datesBetween('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
});

// ─── from / to ──────────────────────────────────────────────────

test('a picked period: whole local days, the period before it as long, a day still running ends now', () => {
  const now = new Date('2026-12-08T10:00:00Z'); // 13:00 in Riyadh
  const tz = 'Asia/Riyadh';
  assert.strictEqual(zd.dayRange({}, tz, { now }), null, 'no from / to: the preset stays');
  assert.strictEqual(zd.dayRange({ from: '', to: '' }, tz, { now }), null);

  const past = zd.dayRange({ from: '2026-12-01', to: '2026-12-03' }, tz, { now });
  assert.deepStrictEqual([past.days, past.from, past.to, past.dates], [3, '2026-12-01', '2026-12-03', ['2026-12-01', '2026-12-02', '2026-12-03']]);
  assert.deepStrictEqual([iso(past.start), iso(past.end), iso(past.prevStart)], ['2026-11-30T21:00:00.000Z', '2026-12-03T21:00:00.000Z', '2026-11-27T21:00:00.000Z']);

  const oneDay = zd.dayRange({ from: '2026-12-05', to: '2026-12-05' }, tz, { now });
  assert.deepStrictEqual([oneDay.days, iso(oneDay.start), iso(oneDay.end), iso(oneDay.prevStart)], [1, '2026-12-04T21:00:00.000Z', '2026-12-05T21:00:00.000Z', '2026-12-03T21:00:00.000Z']);

  const today = zd.dayRange({ from: '2026-12-08', to: '2026-12-08' }, tz, { now });
  assert.deepStrictEqual([today.days, iso(today.start), iso(today.end)], [1, '2026-12-07T21:00:00.000Z', iso(now)], 'capped at now');
  assert.strictEqual(iso(today.prevStart), '2026-12-07T08:00:00.000Z', 'the 13 hours before it');

  const ahead = zd.dayRange({ from: '2026-12-07', to: '2026-12-31' }, tz, { now });
  assert.deepStrictEqual([ahead.to, ahead.days, ahead.dates.length, iso(ahead.end)], ['2026-12-08', 2, 2, iso(now)], 'days after today are not counted');

  // Today in the account's timezone, not the server's: 22:30 UTC on the 7th is already the 8th in Riyadh
  const lateUtc = new Date('2026-12-07T22:30:00Z');
  assert.strictEqual(zd.dayRange({ from: '2026-12-08', to: '2026-12-08' }, tz, { now: lateUtc }).days, 1);
  rejects400(() => zd.dayRange({ from: '2026-12-08', to: '2026-12-08' }, 'UTC', { now: lateUtc }), /future/);

  // A DST day is 23 hours long, and still one day
  const ny = zd.dayRange({ from: '2026-03-08', to: '2026-03-08' }, 'America/New_York', { now });
  assert.deepStrictEqual([ny.days, (ny.end - ny.start) / 3600e3], [1, 23]);
});

test('a picked period is refused with a 400 that says why', () => {
  const now = new Date('2026-12-08T10:00:00Z');
  const tz = 'Asia/Riyadh';
  rejects400(() => zd.dayRange({ from: '2026-12-01' }, tz, { now }), /both from and to/);
  rejects400(() => zd.dayRange({ to: '2026-12-01' }, tz, { now }), /both from and to/);
  rejects400(() => zd.dayRange({ from: '2026-02-30', to: '2026-03-01' }, tz, { now }), /^from must be a real date/);
  rejects400(() => zd.dayRange({ from: '2026-12-01', to: '12/05/2026' }, tz, { now }), /^to must be a real date/);
  rejects400(() => zd.dayRange({ from: ['2026-12-01', '2026-12-02'], to: '2026-12-03' }, tz, { now }), /^from must be a real date/);
  rejects400(() => zd.dayRange({ from: '2026-12-05', to: '2026-12-01' }, tz, { now }), /on or before/);
  rejects400(() => zd.dayRange({ from: '2025-12-07', to: '2026-12-08' }, tz, { now }), /at most 366 days/);
  assert.strictEqual(zd.dayRange({ from: '2025-12-08', to: '2026-12-08' }, tz, { now }).days, 366, '366 days is allowed');
  rejects400(() => zd.dayRange({ from: '2026-12-09', to: '2026-12-09' }, tz, { now }), /future/);
});

test('a list filter by day: from and / or to, local days', () => {
  const tz = 'Asia/Riyadh';
  assert.strictEqual(zd.dayFilter({}, tz), null);
  assert.deepStrictEqual(zd.dayFilter({ from: '2026-12-01' }, tz), { gte: new Date('2026-11-30T21:00:00Z') });
  assert.deepStrictEqual(zd.dayFilter({ to: '2026-12-01' }, tz), { lt: new Date('2026-12-01T21:00:00Z') });
  assert.deepStrictEqual(zd.dayFilter({ from: '2026-12-01', to: '2026-12-01' }, tz), { gte: new Date('2026-11-30T21:00:00Z'), lt: new Date('2026-12-01T21:00:00Z') });
  rejects400(() => zd.dayFilter({ from: '2026-12-02', to: '2026-12-01' }, tz), /on or before/);
  rejects400(() => zd.dayFilter({ to: 'yesterday' }, tz), /^to must be a real date/);
});

// ─── The endpoints ──────────────────────────────────────────────

const T = 'T';
const TZ = 'Asia/Riyadh';
const TODAY = zd.localDate(TZ);
const day = (n) => zd.addDays(TODAY, -n);
// A moment of a local day: `hours` after its midnight in Riyadh
const at = (n, hours) => new Date(zd.startOfDay(day(n), TZ).getTime() + hours * 3600e3);

let seq = 0;
const log = (channelId, createdAt, status = 'SENT', extra = {}) => ({
  id: `l${++seq}`, tenantId: T, channelId, phone: '966500000001', messageType: 'CUSTOM', status, errorMessage: status === 'FAILED' ? 'Not on WhatsApp' : null, createdAt, ...extra
});

const db = {
  tenant: [{ id: T, name: 'Shop', email: 'o@shop.sa', isActive: true, plan: 'PRO', walletBalance: 50, currency: 'SAR', customFeatures: { META_API: true, BAILEYS_SEND_MESSAGE: true, LIVE_CHAT: true } }],
  planSetting: [],
  subUser: [
    // Limited to the second QR number, and to the oldest one (which also has the sends from before numbers)
    { id: 'u1', tenantId: T, name: 'Sara', role: 'AGENT', isActive: true, channelId: 'qrB', permissions: { can_view_logs: true, can_view_analytics: true } },
    { id: 'u2', tenantId: T, name: 'Omar', role: 'AGENT', isActive: true, channelId: 'qrA', permissions: { can_view_logs: true, can_view_analytics: true } }
  ],
  whatsAppChannel: [
    { id: 'qrA', tenantId: T, providerType: 'BAILEYS', name: 'Main', status: 'CONNECTED', phoneNumber: '966511111111', createdAt: new Date(1) },
    { id: 'qrB', tenantId: T, providerType: 'BAILEYS', name: 'Sales', status: 'CONNECTED', phoneNumber: '966522222222', createdAt: new Date(2) },
    { id: 'm1', tenantId: T, providerType: 'META_CLOUD', name: 'Support', status: 'CONNECTED', createdAt: new Date(3) }
  ],
  messageLog: [
    // Three days ago: two sent and one failed in the morning, one sent late in the evening
    log('qrA', at(3, 10)), log('qrA', at(3, 10.5)), log('qrA', at(3, 11), 'FAILED'), log('qrA', at(3, 23.5)),
    // Two days ago, the busiest: the oldest number, the second number, and a send from before numbers were kept apart
    log('qrA', at(2, 9)), log('qrB', at(2, 9), 'SENT', { phone: '966577777777' }), log('qrB', at(2, 10)), log('qrB', at(2, 11)), log(null, at(2, 12)),
    // Yesterday: 00:30 in Riyadh is still the day before in UTC; it belongs to yesterday
    log('qrA', at(1, 0.5)), log('qrA', at(1, 12)),
    // Four days ago: the period before a 3-day pick
    log('qrA', at(4, 10)), log('qrA', at(4, 11)),
    // Today
    log('qrA', new Date(Date.now() - 1000)),
    // The Meta number's API sends: one sent, one still queued
    log('m1', at(2, 15), 'SENT', { messageType: 'OTP' }), log('m1', at(2, 16), 'QUEUED'),
    // Another account
    { ...log('qrA', at(2, 9)), tenantId: 'OTHER' }
  ],
  ticket: [
    { id: 't1', tenantId: T, channelId: 'm1', status: 'OPEN', createdAt: at(2, 9), resolvedAt: null, rating: null, assignedToId: null, categoryId: null },
    { id: 't2', tenantId: T, channelId: 'm1', status: 'CLOSED', createdAt: at(5, 9), resolvedAt: at(1, 9), rating: 5, assignedToId: null, categoryId: null }
  ],
  ticketCategory: [],
  campaign: [
    // A Meta campaign two days ago: 3 sent, 1 failed
    { id: 'c1', tenantId: T, channelId: 'm1', campaignType: 'META_CLOUD', name: 'Offer', status: 'COMPLETED', metaCategory: 'MARKETING', createdAt: at(2, 14), _count: { targets: 4, interactions: 0 } }
  ],
  campaignTarget: [
    { id: 'ct1', campaignId: 'c1', status: 'SENT' }, { id: 'ct2', campaignId: 'c1', status: 'READ' },
    { id: 'ct3', campaignId: 'c1', status: 'DELIVERED' }, { id: 'ct4', campaignId: 'c1', status: 'FAILED' }
  ],
  walletTransaction: []
};
const FakePrisma = createFakePrisma(db);
inject('@prisma/client', {
  PrismaClient: class extends FakePrisma {
    constructor() {
      super();
      this.walletTransaction.aggregate = async () => ({ _sum: { amount: null } });
    }
  }
});

// Live Chat on the Meta number: a thread with the team's replies (Mongo stand-ins, enough for these queries)
const THREAD = 'th1';
const chatMessages = [
  { _id: 'cm1', threadId: THREAD, direction: 'INBOUND', content: 'hi', createdAt: at(3, 8) },
  { _id: 'cm2', threadId: THREAD, direction: 'OUTBOUND', content: 'hello', senderId: 'u1', createdAt: at(3, 9) },
  { _id: 'cm3', threadId: THREAD, direction: 'OUTBOUND', content: 'a', senderId: 'u1', createdAt: at(2, 9) },
  { _id: 'cm4', threadId: THREAD, direction: 'OUTBOUND', content: 'b', senderId: 'u1', createdAt: at(2, 10) },
  { _id: 'cm5', threadId: THREAD, direction: 'OUTBOUND', content: 'note', isInternal: true, createdAt: at(2, 11) }
];
const mongoMatch = (doc, query) => Object.entries(query).every(([key, cond]) => {
  const value = doc[key];
  if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
    return (!cond.$in || cond.$in.map(String).includes(String(value)))
      && (!cond.$gte || value >= cond.$gte) && (!cond.$lt || value < cond.$lt);
  }
  return value === cond;
});
inject(fromRoot('src/models/mongo/ChatThread'), {
  find: (query) => ({
    select: () => ({ lean: async () => [{ _id: THREAD, tenantId: T, channelId: 'm1', createdAt: at(10, 9), lastMessageAt: at(2, 11), tagIds: [] }].filter(t => mongoMatch(t, query)) })
  })
});
inject(fromRoot('src/models/mongo/ChatMessage'), {
  aggregate: (pipeline) => ({
    allowDiskUse: async () => chatMessages
      .filter(m => mongoMatch(m, pipeline[0].$match))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(m => ({ ...m, isRating: /^\[العميل قام بتقييم/.test(m.content) }))
  })
});
inject(fromRoot('src/models/mongo/ChatTag'), { find: () => ({ sort: () => ({ lean: async () => [] }) }) });
inject(fromRoot('src/models/mongo/CampaignDelivery'), { aggregate: async () => [] });
inject(fromRoot('src/models/mongo/PaymentGateway'), { findOne: () => ({ select: () => ({ lean: async () => null }) }) });
inject(fromRoot('src/models/mongo/Team'), { find: () => ({ select: () => ({ lean: async () => [] }) }) });
inject(fromRoot('src/modules/meta/meta.analytics'), { fetchForChannels: async () => ({ available: false, reason: 'NO_CREDENTIALS' }) });
inject(fromRoot('src/modules/billing/billing.service'), {
  getUsage: async () => ({ messagesSent: 0, messagesFailed: 0, monthlyLimit: 1000, unlimited: false, remaining: 1000 })
});

const shiftService = require(fromRoot('src/modules/workforce/shift.service'));
shiftService.getTimezone = async () => TZ;
shiftService.getOnShiftUserIds = async () => [];
require(fromRoot('src/modules/chat/chat.stage.service')).getConfig = async () => ({ enabled: false, stages: [] });

let server;
let url;
let tokens;
before(async () => {
  const express = require(fromRoot('node_modules/express'));
  const jwt = require(fromRoot('node_modules/jsonwebtoken'));
  const app = express();
  app.use('/api/dashboard', require(fromRoot('src/modules/dashboard/dashboard.routes')));
  app.use('/api/v1/analytics', require(fromRoot('src/modules/analytics/analytics.routes')));
  app.use('/api/logs', require(fromRoot('src/modules/logs/logs.routes')));
  // As src/app.js answers the { status, message, code } errors the services throw
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: { message: err.message, ...(err.code && { code: err.code }) } }));
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  const sign = (claims) => jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: '1h' });
  tokens = {
    owner: sign({ tenantId: T, email: 'o@shop.sa' }),
    sara: sign({ tenantId: T, isSubUser: true, subUserId: 'u1' }),
    omar: sign({ tenantId: T, isSubUser: true, subUserId: 'u2' })
  };
});
after(() => server?.close());

const get = async (path, query = {}, who = 'owner') => {
  const res = await fetch(`${url}${path}?${new URLSearchParams(query)}`, { headers: { Authorization: `Bearer ${tokens[who]}` } });
  return { status: res.status, body: await res.json() };
};
const threeDays = { from: day(3), to: day(1) };

test('QR analytics for picked days: exactly those local days, the 3 days before to compare, the daily average', async () => {
  const { status, body } = await get('/api/v1/analytics/qr', threeDays);
  assert.strictEqual(status, 200, JSON.stringify(body));
  const d = body.data;
  assert.deepStrictEqual([d.range.from, d.range.to, d.range.days, d.range.timezone], [day(3), day(1), 3, TZ]);
  assert.strictEqual(d.range.start, iso(zd.startOfDay(day(3), TZ)));
  assert.deepStrictEqual(d.daily, [
    { date: day(3), sent: 3, failed: 1 },
    { date: day(2), sent: 5, failed: 0 },
    { date: day(1), sent: 2, failed: 0 } // with the send at 00:30 Riyadh time
  ]);
  assert.deepStrictEqual([d.messages.total, d.messages.sent, d.messages.failed], [11, 10, 1], 'not the Meta number, not today, not another account');
  assert.strictEqual(d.messages.sentChange, 400, '10 sent against 2 in the 3 days before');
  assert.deepStrictEqual(d.perDay, { days: 3, avgSent: 3.3, peak: { date: day(2), sent: 5 } });
});

test('QR analytics for one day, and the presets as before (n days, the average over n)', async () => {
  const one = (await get('/api/v1/analytics/qr', { from: day(2), to: day(2) })).body.data;
  assert.deepStrictEqual(one.daily, [{ date: day(2), sent: 5, failed: 0 }]);
  assert.deepStrictEqual(one.perDay, { days: 1, avgSent: 5, peak: { date: day(2), sent: 5 } });
  assert.strictEqual(one.messages.sentChange, 66.7, 'against the 3 sent the day before');

  const today = (await get('/api/v1/analytics/qr', { from: TODAY, to: TODAY })).body.data;
  assert.deepStrictEqual([today.messages.sent, today.daily.length, today.perDay.avgSent], [1, 1, 1]);

  const week = (await get('/api/v1/analytics/qr', { days: 7 })).body.data;
  assert.deepStrictEqual([week.range.days, week.range.from, week.messages.sent], [7, undefined, 13]);
  assert.deepStrictEqual(week.perDay, { days: 7, avgSent: 1.9, peak: { date: day(2), sent: 5 } });
  assert.strictEqual(week.daily.at(-1).date, TODAY);
});

test('a bad period is a 400 with the reason, on every report', async () => {
  const cases = [
    [{ from: day(1) }, /both from and to/],
    [{ from: '2026-02-30', to: day(1) }, /from must be a real date/],
    [{ from: day(1), to: day(3) }, /on or before/],
    [{ from: zd.addDays(TODAY, -400), to: TODAY }, /at most 366 days/],
    [{ from: zd.addDays(TODAY, 1), to: zd.addDays(TODAY, 1) }, /future/]
  ];
  for (const path of ['/api/v1/analytics/qr', '/api/v1/analytics/meta', '/api/v1/analytics/tickets', '/api/dashboard/overview']) {
    for (const [query, pattern] of cases) {
      const { status, body } = await get(path, query);
      assert.strictEqual(status, 400, `${path} ${JSON.stringify(query)}`);
      assert.match(body.error.message, pattern);
      assert.strictEqual(body.error.code, 'INVALID_DATE_RANGE');
    }
  }
});

test('Meta analytics for picked days: the average uses the "Messages sent" total (with campaigns), the peak the rows', async () => {
  const { status, body } = await get('/api/v1/analytics/meta', threeDays);
  assert.strictEqual(status, 200, JSON.stringify(body));
  const d = body.data;
  assert.deepStrictEqual([d.range.from, d.range.to, d.range.days], [day(3), day(1), 3]);
  assert.deepStrictEqual(d.daily, [
    { date: day(3), inbound: 1, outbound: 1 },
    { date: day(2), inbound: 0, outbound: 3 }, // two replies and one API send (the queued one and the note are not sent)
    { date: day(1), inbound: 0, outbound: 0 }
  ]);
  // chats 3 + API 1 + campaign 3 sent and 1 failed
  assert.strictEqual(d.sent.total, 8);
  assert.deepStrictEqual(d.perDay, { days: 3, avgSent: 2.7, peak: { date: day(2), sent: 3 } });
});

test('ticket analytics for picked days', async () => {
  const d = (await get('/api/v1/analytics/tickets', threeDays)).body.data;
  assert.deepStrictEqual([d.range.from, d.range.to, d.range.days, d.range.timezone], [day(3), day(1), 3, TZ]);
  assert.deepStrictEqual(d.daily, [
    { date: day(3), opened: 0, closed: 0 },
    { date: day(2), opened: 1, closed: 0 },
    { date: day(1), opened: 0, closed: 1 }
  ]);
  assert.deepStrictEqual([d.summary.opened, d.summary.closed], [1, 1]);
});

test('home page for picked days: the chart\'s "sent" per day and its average', async () => {
  const { status, body } = await get('/api/dashboard/overview', threeDays);
  assert.strictEqual(status, 200, JSON.stringify(body));
  const { period, conversations: c, payments } = body.data;
  assert.deepStrictEqual([period.from, period.to, period.days, period.timezone], [day(3), day(1), 3, TZ]);
  // Sent = replies in the conversations + every API send that went out (a failed QR send too; not queued ones)
  assert.deepStrictEqual(c.daily.map(r => [r.date, r.outbound]), [[day(3), 1 + 4], [day(2), 2 + 6], [day(1), 2]]);
  assert.deepStrictEqual(c.perDay, { days: 3, avgSent: 5, peak: { date: day(2), sent: 8 } });
  assert.deepStrictEqual(payments, { connected: false });

  const preset = (await get('/api/dashboard/overview', { days: 30 })).body.data;
  assert.deepStrictEqual([preset.period.days, preset.period.from, preset.conversations.perDay.days], [30, undefined, 30]);
});

test('Logs: the recipient, the status and the local days the page sends are applied', async () => {
  const total = async (query, who) => {
    const { status, body } = await get('/api/logs', { limit: 100, ...query }, who);
    assert.strictEqual(status, 200, JSON.stringify(body));
    assert.strictEqual(body.data.length, body.meta.total);
    return body.meta.total;
  };
  assert.strictEqual(await total({}), 16, 'every log of the account');
  assert.strictEqual(await total({ from: day(1), to: day(1) }), 2, 'yesterday, with 00:30 Riyadh time');
  assert.strictEqual(await total({ from: day(2), to: day(2) }), 7);
  assert.strictEqual(await total({ from: day(1) }), 3, 'from yesterday on');
  assert.strictEqual(await total({ to: day(4) }), 2, 'up to four days ago');
  assert.strictEqual(await total({ status: 'FAILED' }), 1);
  assert.strictEqual(await total({ status: 'QUEUED', from: day(2), to: day(2) }), 1);
  assert.strictEqual(await total({ phone: '+966 5777' }), 1, 'part of the number, typed with + and spaces');

  assert.strictEqual((await get('/api/logs', { status: 'sent' })).status, 400, 'the exact status');
  const bad = await get('/api/logs', { from: day(1), to: day(3) });
  assert.deepStrictEqual([bad.status, bad.body.error.code], [400, 'INVALID_DATE_RANGE']);

  // Employees: only their numbers; the oldest QR number also has the sends from before numbers were kept apart
  assert.strictEqual(await total({}, 'sara'), 3);
  assert.strictEqual(await total({}, 'omar'), 11);
  assert.strictEqual(await total({ from: day(2), to: day(2) }, 'omar'), 2);
});
