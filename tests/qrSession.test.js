// A QR number's socket (session.manager.js) with a stand-in for WhatsApp: keyword auto-replies go out in the
// number's turn after "typing…", once a minute per chat, never in groups, only from the QR bot's rules, and are
// kept in the message log; the number is not shown "online" all the time; a ban (403) is final: the number is
// marked banned, not reconnected, and its campaigns stop.
require('./helpers/env');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Boom } = require('@hapi/boom');
const { inject, fromRoot } = require('./helpers/env');
const { createFakePrisma } = require('./helpers/fakePrisma');

process.env.WA_SESSIONS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wakeel-qr-session-'));
process.env.WA_WEB_VERSION = '2,3000,1';
process.env.QR_GAP_MIN_MS = '10';
process.env.QR_GAP_MAX_MS = '20';

const T = 'T1';
const PHONE = '966500000000';
const db = {
  tenant: [{ id: T, plan: 'PRO', isActive: true, customFeatures: null, sessionStatus: 'DISCONNECTED', whatsappPhone: null }],
  whatsAppChannel: [{ id: 'q1', tenantId: T, providerType: 'BAILEYS', name: '', status: 'CONNECTING', phoneNumber: null, settings: {}, createdAt: new Date(1) }],
  autoResponder: [
    { id: 'r-qr', tenantId: T, isActive: true, channelId: null, allChannels: false, campaignId: null, keyword: 'price', matchType: 'CONTAINS', responseType: 'TEXT', message: 'Our prices are on the site' },
    { id: 'r-meta', tenantId: T, isActive: true, channelId: 'meta1', allChannels: true, campaignId: null, keyword: 'hello', matchType: 'CONTAINS', responseType: 'TEXT', message: 'A Meta rule' }
  ],
  campaign: [],
  campaignTarget: [],
  buttonInteraction: [],
  messageLog: []
};
inject('@prisma/client', { PrismaClient: createFakePrisma(db) });

const stopped = [];
inject(fromRoot('src/modules/campaign/campaign.service'), { stopNumberCampaigns: async (tenantId, channelId) => { stopped.push([tenantId, channelId]); return 1; } });
inject(fromRoot('src/modules/webhooks/webhook.events'), { qrMessageReceived: async () => {} });
inject(fromRoot('src/modules/webhook/webhook.service'), { dispatchClientSync: () => {} });
inject(fromRoot('src/models/mongo/Team'), { find: () => ({ select: () => ({ lean: async () => [] }) }) });

const counters = new Map();
inject(fromRoot('src/config/redis'), {
  redisClient: {
    get: async (key) => (counters.has(key) ? String(counters.get(key)) : null),
    multi: () => {
      const ops = [];
      const chain = { incr: (k) => { ops.push(() => counters.set(k, (counters.get(k) || 0) + 1)); return chain; }, expire: () => chain, exec: async () => ops.forEach(op => op()) };
      return chain;
    }
  }
});

// The stand-in socket: what was sent, and the options it was made with
const sockets = [];
inject('@whiskeysockets/baileys', {
  default: (options) => {
    const sock = {
      options,
      ev: new EventEmitter(),
      user: { id: `${PHONE}:7@s.whatsapp.net` },
      sent: [],
      steps: [],
      sendPresenceUpdate: async (state, jid) => { sock.steps.push([state, jid]); },
      sendMessage: async (jid, content) => { sock.steps.push(['send', jid]); sock.sent.push([jid, content]); return { key: { id: `m${sock.sent.length}` } }; },
      end: () => {},
      logout: async () => {}
    };
    sockets.push(sock);
    return sock;
  },
  useMultiFileAuthState: async () => ({ state: {}, saveCreds: () => {} }),
  DisconnectReason: { loggedOut: 401, forbidden: 403 },
  Browsers: {},
  fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 1] }),
  fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] })
});

const pacer = require(fromRoot('src/modules/whatsapp/qr.pacer'));
pacer.reset({ loader: async () => null });
pacer.typingMs = () => 5; // short "typing" for the test
const sessionManager = require(fromRoot('src/modules/whatsapp/session.manager'));

const settle = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));
const incoming = (text, jid = '966511111111@s.whatsapp.net') => ({
  type: 'notify',
  messages: [{ key: { remoteJid: jid, fromMe: false, id: `in-${Math.random()}` }, message: { conversation: text }, pushName: 'Sara' }]
});

let sock;

test('the socket is not "online" all the time, and a newly linked phone starts its warm-up', async () => {
  sock = await sessionManager.createSession('q1');
  assert.strictEqual(sock.options.markOnlineOnConnect, false);

  sock.ev.emit('connection.update', { connection: 'open' });
  await settle();
  const row = db.whatsAppChannel.find(c => c.id === 'q1');
  assert.strictEqual(row.status, 'CONNECTED');
  assert.strictEqual(row.phoneNumber, PHONE);
  assert.strictEqual(row.settings.linkedPhone, PHONE);
  assert.ok(Date.now() - new Date(row.settings.linkedAt).getTime() < 60000, 'linked now');
  assert.strictEqual(pacer.limitOf('q1'), pacer.dailyLimitFor(0));
});

test('a keyword auto-reply goes out after "typing…", is logged, and is not repeated to the same chat within a minute', async () => {
  sock.ev.emit('messages.upsert', incoming('what is the price?'));
  await settle(150);
  assert.deepStrictEqual(sock.sent, [['966511111111@s.whatsapp.net', { text: 'Our prices are on the site' }]]);
  assert.deepStrictEqual(sock.steps.map(s => s[0]), ['composing', 'paused', 'send']);
  const logged = db.messageLog.filter(l => l.messageType === 'AUTO_REPLY');
  assert.deepStrictEqual(logged.map(l => [l.tenantId, l.channelId, l.phone, l.status]), [[T, 'q1', '966511111111', 'SENT']]);

  // Same chat, same keyword at once: no second reply
  sock.ev.emit('messages.upsert', incoming('price again'));
  await settle(150);
  assert.strictEqual(sock.sent.length, 1);

  // Another chat gets its own reply
  sock.ev.emit('messages.upsert', incoming('price', '966522222222@s.whatsapp.net'));
  await settle(150);
  assert.strictEqual(sock.sent.length, 2);
});

test('no auto-replies in groups or status updates, and never from a Meta number\'s rules', async () => {
  sock.ev.emit('messages.upsert', incoming('price', '120363000000000000@g.us'));
  sock.ev.emit('messages.upsert', incoming('price', 'status@broadcast'));
  sock.ev.emit('messages.upsert', incoming('hello', '966533333333@s.whatsapp.net'));
  await settle(200);
  assert.strictEqual(sock.sent.length, 2);
});

test('a ban (403) is final: marked banned, not reconnected, campaigns stopped', async () => {
  sock.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: new Boom('Forbidden', { statusCode: 403 }) } });
  await settle();
  const row = db.whatsAppChannel.find(c => c.id === 'q1');
  assert.strictEqual(row.status, 'DISCONNECTED');
  assert.strictEqual(row.settings.error, 'BANNED');
  assert.deepStrictEqual(stopped, [[T, 'q1']]);
  assert.strictEqual(sessionManager.reconnectAttempts.has('q1'), false);
  assert.strictEqual(sessionManager.getSession('q1'), undefined);
});
