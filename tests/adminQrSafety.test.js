// Admin → account → QR number ban protection: the account's own values are cleaned when saved, and the page
// shows each QR number's messages today against its limit (qr.pacer.js).
require('./helpers/env');
const { test } = require('node:test');
const assert = require('node:assert');
const { inject, fromRoot } = require('./helpers/env');

process.env.QR_DAILY_LIMIT = '1000';
process.env.QR_WARMUP_START = '50';
process.env.QR_WARMUP_DAYS = '14';
process.env.QR_GAP_MIN_MS = '3000';
process.env.QR_GAP_MAX_MS = '8000';

const DAY = 86400000;
const tenants = {
  acme: { id: 'acme', customFeatures: { LIVE_CHAT: true, qrSafety: { dailyLimit: 200 } } }
};
const channels = [
  { id: 'old', tenantId: 'acme', providerType: 'BAILEYS', name: 'Sales', phoneNumber: '966500000001', status: 'CONNECTED', settings: { linkedPhone: '966500000001', linkedAt: null } },
  { id: 'new', tenantId: 'acme', providerType: 'BAILEYS', name: '', phoneNumber: '966500000002', status: 'CONNECTED', settings: { linkedPhone: '966500000002', linkedAt: new Date(Date.now() - 2.5 * DAY).toISOString() } },
  { id: 'banned', tenantId: 'acme', providerType: 'BAILEYS', name: 'Old SIM', phoneNumber: '966500000003', status: 'DISCONNECTED', settings: { error: 'BANNED' } },
  { id: 'gone', tenantId: 'acme', providerType: 'BAILEYS', name: '', phoneNumber: null, status: 'REMOVED', settings: {} },
  { id: 'meta', tenantId: 'acme', providerType: 'META_CLOUD', name: '', phoneNumber: '966500000009', status: 'CONNECTED', settings: {} }
];
let saved = null;
inject(fromRoot('src/config/prisma'), {
  tenant: {
    findUnique: async ({ where }) => tenants[where.id] || null,
    update: async ({ where, data }) => { saved = data; return { ...tenants[where.id], ...data }; }
  },
  whatsAppChannel: {
    findMany: async ({ where }) => channels.filter(c => c.tenantId === where.tenantId && c.providerType === where.providerType && c.status !== where.status.not)
  }
});
const counters = { 'old': 180, 'new': 40 };
inject(fromRoot('src/config/redis'), {
  redisClient: { get: async (key) => { const id = key.split(':')[2]; return counters[id] !== undefined ? String(counters[id]) : null; } }
});

const adminService = require(fromRoot('src/modules/admin/admin.service'));

test('saving keeps only valid QR values and drops an empty set', async () => {
  await adminService.updateSettings('acme', { customFeatures: { LIVE_CHAT: true, qrSafety: { dailyLimit: '300', gapMin: '', gapMax: 900, warmup: false } } });
  assert.deepStrictEqual(saved.customFeatures, { LIVE_CHAT: true, qrSafety: { dailyLimit: 300, gapMax: 600, warmup: false } });

  await adminService.updateSettings('acme', { customFeatures: { LIVE_CHAT: true, qrSafety: { dailyLimit: '', warmup: true } } });
  assert.deepStrictEqual(saved.customFeatures, { LIVE_CHAT: true });

  // Other settings pass through untouched
  await adminService.updateSettings('acme', { customFeatures: { LIVE_CHAT: true, limits: { maxQrNumbers: 3 } } });
  assert.deepStrictEqual(saved.customFeatures, { LIVE_CHAT: true, limits: { maxQrNumbers: 3 } });
});

test('the account page shows each QR number today against its own limit, the warm-up day and the settings in force', async () => {
  const out = await adminService.getQrSafety('acme');
  assert.deepStrictEqual(out.own, { dailyLimit: 200 });
  assert.deepStrictEqual(out.inForce, { dailyLimit: 200, gapMin: 3, gapMax: 8, warmup: true });
  assert.deepStrictEqual(out.defaults, { dailyLimit: 1000, gapMin: 3, gapMax: 8, warmupStart: 50, warmupDays: 14 });
  assert.deepStrictEqual(out.numbers.map(n => n.id), ['old', 'new', 'banned']); // QR only, not the removed one

  const [old, fresh, banned] = out.numbers;
  assert.deepStrictEqual({ sentToday: old.sentToday, limit: old.limit, warmupDay: old.warmupDay }, { sentToday: 180, limit: 200, warmupDay: null });
  // Day 3 of the warm-up toward the account's 200: 50 × 4^(2/14) ≈ 61
  assert.deepStrictEqual({ sentToday: fresh.sentToday, limit: fresh.limit, warmupDay: fresh.warmupDay }, { sentToday: 40, limit: 61, warmupDay: 3 });
  assert.deepStrictEqual({ status: banned.status, error: banned.error, sentToday: banned.sentToday }, { status: 'DISCONNECTED', error: 'BANNED', sentToday: 0 });

  await assert.rejects(adminService.getQrSafety('nobody'), (e) => e.status === 404);
});
