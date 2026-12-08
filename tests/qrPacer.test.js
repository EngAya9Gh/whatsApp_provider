// QR numbers send like a person, not a machine (qr.pacer.js): one message at a time per number, a random gap
// apart, a daily limit that grows over a new phone's first two weeks. Every WhatsAppService send waits its turn.
require('./helpers/env');
const { test } = require('node:test');
const assert = require('node:assert');
const { inject, fromRoot } = require('./helpers/env');

// Small values so the test runs in milliseconds; the shape is what is checked
process.env.QR_GAP_MIN_MS = '40';
process.env.QR_GAP_MAX_MS = '60';
process.env.QR_DAILY_LIMIT = '10';
process.env.QR_WARMUP_START = '2';
process.env.QR_WARMUP_DAYS = '14';
process.env.QR_MAX_WAIT_MS = '150';
process.env.QR_DAY_TZ = 'Asia/Riyadh';

// Daily counters in memory instead of Redis
const counters = new Map();
inject(fromRoot('src/config/redis'), {
  redisClient: {
    get: async (key) => (counters.has(key) ? String(counters.get(key)) : null),
    multi: () => {
      const ops = [];
      const chain = {
        incr: (key) => { ops.push(() => counters.set(key, (counters.get(key) || 0) + 1)); return chain; },
        expire: () => chain,
        exec: async () => ops.forEach(op => op())
      };
      return chain;
    }
  }
});

const pacer = require(fromRoot('src/modules/whatsapp/qr.pacer'));
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
// No account has its own settings unless a test says so (instead of reading the database)
pacer.reset({ loader: async () => null });

test('the daily limit grows from the warm-up start to the full limit over the warm-up days', () => {
  assert.strictEqual(pacer.dailyLimitFor(0), 2);
  assert.strictEqual(pacer.dailyLimitFor(0.5), 2);
  assert.strictEqual(pacer.dailyLimitFor(14), 10);
  assert.strictEqual(pacer.dailyLimitFor(Infinity), 10);
  let last = 0;
  for (let day = 0; day <= 14; day++) {
    const limit = pacer.dailyLimitFor(day);
    assert.ok(limit >= last && limit <= 10, `day ${day}: ${limit}`);
    last = limit;
  }
});

test('one number sends one message at a time, a gap apart; another number does not wait for it', async () => {
  pacer.reset();
  const spans = { a: [], b: [] };
  const send = (number) => pacer.run(number, async () => {
    const start = Date.now();
    await sleep(10);
    spans[number].push([start, Date.now()]);
  });
  await pacer.patiently(() => Promise.all([send('a'), send('a'), send('a'), send('b')]));

  assert.strictEqual(spans.a.length, 3);
  for (let i = 1; i < spans.a.length; i++) {
    const gap = spans.a[i][0] - spans.a[i - 1][1];
    assert.ok(gap >= 38, `gap ${gap} ms between messages ${i - 1} and ${i}`);
  }
  // Number b did not wait for number a's line: it sent before a's second message
  assert.ok(spans.b[0][0] < spans.a[1][0], 'b waited for a');
});

test('a caller who would wait too long is refused at once, a campaign (patiently) waits', async () => {
  pacer.reset();
  const runs = Array.from({ length: 6 }, () => pacer.run('busy', async () => 'sent').catch(e => e));
  const results = await Promise.all(runs);
  assert.ok(results.some(r => r === 'sent'));
  const refused = results.filter(r => r && r.code === 'QR_NUMBER_BUSY');
  assert.ok(refused.length > 0, 'some were refused');
  assert.ok(refused.every(r => r.status === 429 && /Try again/.test(r.message)));

  pacer.reset();
  const patient = await pacer.patiently(() => Promise.all(Array.from({ length: 6 }, () => pacer.run('busy2', async () => 'sent'))));
  assert.deepStrictEqual(patient, Array(6).fill('sent'));
});

test('a newly linked phone stops at its warm-up limit; an older one has the full limit', async () => {
  pacer.reset();
  counters.clear();
  pacer.setLinkedAt('new', new Date());
  pacer.setLinkedAt('old', null);
  await pacer.patiently(async () => {
    await pacer.run('new', async () => 1);
    await pacer.run('new', async () => 2);
    await assert.rejects(pacer.run('new', async () => 3), (e) => e.status === 429 && e.code === 'QR_DAILY_LIMIT' && /2 messages today/.test(e.message));
    for (let i = 0; i < 3; i++) await pacer.run('old', async () => i);
  });
  assert.strictEqual(await pacer.sentToday('new'), 2);
  assert.strictEqual(await pacer.sentToday('old'), 3);
});

test('a campaign that reached the limit resumes tomorrow morning (Riyadh), within the hour after 09:00', () => {
  const now = Date.UTC(2026, 11, 8, 20, 0); // 23:00 in Riyadh
  const nine = Date.UTC(2026, 11, 9, 6, 0); // 09:00 the next day in Riyadh
  for (let i = 0; i < 20; i++) {
    const at = pacer.resumeTime(now);
    assert.ok(at >= nine && at < nine + 3600000, new Date(at).toISOString());
  }
  // Just after midnight in Riyadh (21:30 UTC the day before) "tomorrow" is the next local day
  const afterMidnight = Date.UTC(2026, 11, 8, 21, 30);
  assert.ok(pacer.resumeTime(afterMidnight) >= Date.UTC(2026, 11, 10, 6, 0));
});

test('"typing…" lasts about as long as typing the text, never the same twice', () => {
  const short = pacer.typingMs('Hi');
  const long = pacer.typingMs('x'.repeat(400));
  assert.ok(short >= 960 && short <= 1440, `short ${short}`);
  assert.ok(long >= 4800 && long <= 7200, `long ${long}`);
  const many = new Set(Array.from({ length: 20 }, () => pacer.typingMs('the same message')));
  assert.ok(many.size > 1);
});

test('WhatsAppService sends of one number go out one by one, with "typing" first, on the socket of the moment', async () => {
  pacer.reset();
  counters.clear();
  const events = [];
  const sock = (name) => ({
    user: { id: '966500000000:1@s.whatsapp.net' },
    presenceSubscribe: async () => {},
    sendPresenceUpdate: async (state, jid) => { events.push([name, state, jid]); },
    sendMessage: async (jid, content) => {
      events.push([name, 'send', jid, content.text]);
      return { key: { id: `${name}-${content.text}` } };
    }
  });
  let current = sock('first');
  inject(fromRoot('src/modules/whatsapp/session.manager'), {
    getSession: (id) => (id === 'n1' ? current : null),
    tenantOf: (id) => (id === 'n1' ? 't1' : null)
  });
  inject(fromRoot('src/modules/whatsapp/qr.numbers'), {
    defaultNumber: async () => ({ id: 'n1' }),
    get: async () => null
  });
  inject(fromRoot('src/modules/webhook/webhook.service'), { dispatchClientSync: () => {} });
  delete require.cache[require.resolve(fromRoot('src/modules/whatsapp/whatsapp.service'))];
  const service = require(fromRoot('src/modules/whatsapp/whatsapp.service'));
  // Short "typing" for the test
  const typing = pacer.typingMs;
  pacer.typingMs = () => 5;
  try {
    // Patiently: the test's wait limit (150 ms) is shorter than one estimated turn
    const [one, two] = pacer.patiently(() => [
      service.sendTextMessage('t1', '966500000001', 'one', 'n1'),
      service.sendTextMessage('t1', '966500000002', 'two', 'n1')
    ]);
    await one;
    current = sock('second'); // the number reconnected while "two" waited
    const result = await two;
    assert.deepStrictEqual(result, { key: { id: 'second-two' } });
    assert.deepStrictEqual(events.map(e => e.slice(0, 2)), [
      ['first', 'composing'], ['first', 'paused'], ['first', 'send'],
      ['second', 'composing'], ['second', 'paused'], ['second', 'send']
    ]);
    // Without a number: the company's default number
    assert.deepStrictEqual(await pacer.patiently(() => service.sendTextMessage('t1', '966500000003', 'three')), { key: { id: 'second-three' } });
    // Another company's number
    await assert.rejects(service.sendTextMessage('t2', '966500000004', 'x', 'n1'), (e) => e.status === 404);
  } finally {
    pacer.typingMs = typing;
  }
});

test('the admin\'s values for an account are cleaned: bounds, whole numbers, empty = the default', () => {
  assert.strictEqual(pacer.cleanSettings(null), undefined);
  assert.strictEqual(pacer.cleanSettings({}), undefined);
  assert.strictEqual(pacer.cleanSettings({ dailyLimit: '', gapMin: null, warmup: true }), undefined);
  assert.deepStrictEqual(pacer.cleanSettings({ dailyLimit: '250.7', gapMin: 0, gapMax: 9999, warmup: false }), { dailyLimit: 250, gapMin: 1, gapMax: 600, warmup: false });
  assert.deepStrictEqual(pacer.cleanSettings({ dailyLimit: -5 }), { dailyLimit: 0 });
  // The longest gap is never shorter than the shortest
  assert.deepStrictEqual(pacer.cleanSettings({ gapMin: 20, gapMax: 5 }), { gapMin: 20, gapMax: 20 });

  const defaults = pacer.settingsFrom(null);
  assert.deepStrictEqual(defaults, { dailyLimit: 10, gapMinMs: 40, gapMaxMs: 60, warmup: true });
  // Only the shortest gap set: the default spread (20 ms here) stays above it
  assert.deepStrictEqual(pacer.settingsFrom({ gapMin: 10 }), { dailyLimit: 10, gapMinMs: 10000, gapMaxMs: 10020, warmup: true });
  // 0 = no daily limit
  assert.strictEqual(pacer.limitFor(new Date(), pacer.settingsFrom({ dailyLimit: 0 })), Infinity);
  // Warm-up off: a new phone has the full limit at once
  assert.strictEqual(pacer.limitFor(new Date(), pacer.settingsFrom({ dailyLimit: 300, warmup: false })), 300);
  assert.strictEqual(pacer.limitFor(new Date(), pacer.settingsFrom({ dailyLimit: 300 })), 2);
  assert.strictEqual(pacer.warmupDayOf(new Date(Date.now() - 3.5 * 86400000), pacer.settingsFrom({ dailyLimit: 300 })), 4);
  assert.strictEqual(pacer.warmupDayOf(new Date(), pacer.settingsFrom({ warmup: false })), null);
  assert.strictEqual(pacer.warmupDayOf(null, pacer.settingsFrom(null)), null);
});

test('an account\'s own limit and gap apply to its numbers, read once a minute', async () => {
  const reads = [];
  const own = { acc1: { dailyLimit: 3, warmup: false, gapMin: 1, gapMax: 1 } };
  pacer.reset({ loader: async (tenantId) => { reads.push(tenantId); return own[tenantId] || null; } });
  counters.clear();
  pacer.setLinkedAt('n-acc1', new Date()); // a new phone, but this account's warm-up is off
  pacer.setLinkedAt('n-acc2', new Date()); // a new phone on the defaults: warm-up limit 2

  const times = [];
  await pacer.patiently(async () => {
    for (let i = 0; i < 3; i++) await pacer.run('n-acc1', async () => times.push(Date.now()), { tenantId: 'acc1' });
    await assert.rejects(pacer.run('n-acc1', async () => 'x', { tenantId: 'acc1' }), (e) => e.code === 'QR_DAILY_LIMIT' && /limit of 3 messages/.test(e.message));
    await pacer.run('n-acc2', async () => 1, { tenantId: 'acc2' });
    await pacer.run('n-acc2', async () => 2, { tenantId: 'acc2' });
    await assert.rejects(pacer.run('n-acc2', async () => 3, { tenantId: 'acc2' }), (e) => e.code === 'QR_DAILY_LIMIT');
  });
  // The account's gap (1 s) instead of the default (40–60 ms)
  assert.ok(times[1] - times[0] >= 990 && times[2] - times[1] >= 990, `gaps ${times[1] - times[0]}, ${times[2] - times[1]}`);
  // Each account read once, then kept
  assert.deepStrictEqual(reads.sort(), ['acc1', 'acc2']);
  pacer.reset({ loader: async () => null });
});

test('an account whose settings cannot be read sends on the defaults', async () => {
  pacer.reset({ loader: async () => { throw new Error('database down'); } });
  assert.deepStrictEqual(await pacer.settingsOf('acc3'), pacer.DEFAULTS);
  assert.strictEqual(await pacer.run('n-acc3', async () => 'sent', { tenantId: 'acc3' }), 'sent');
  pacer.reset({ loader: async () => null });
});
