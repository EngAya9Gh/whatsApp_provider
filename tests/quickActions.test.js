// Live Chat composer quick actions: a person sends a question with buttons, a link button or a place through
// the same path as a typed reply (each channel draws what it can), places are read from Google Maps links,
// meeting links come from the member's Google Calendar (Google Meet), their own room or an instant room, and
// the Google tokens are kept encrypted and renewed. Databases, Meta, Google and billing are test doubles.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { inject, fromRoot } = require('./helpers/env');

let threads = [];
let messages = [];
const sends = [];
const CHANNELS = {
  wa: { id: 'wa', tenantId: 'T', providerType: 'META_CLOUD' },
  fb: { id: 'fb', tenantId: 'T', providerType: 'MESSENGER' },
  web: { id: 'web', tenantId: 'T', providerType: 'WEBCHAT' }
};

const asDoc = (data) => ({ ...data, toObject: () => ({ ...data }) });
const chain = (rows) => ({ sort() { return this; }, limit() { return this; }, select() { return this; }, lean: async () => rows });
const lean = (value) => ({ select() { return this; }, lean: async () => (typeof value === 'function' ? value() : value) });

inject(fromRoot('src/models/mongo/ChatThread'), {
  findOne: (q) => {
    const hit = threads.find(t => (q._id ? String(t._id) === String(q._id) : t.channelId === q.channelId && t.contactPhone === q.contactPhone)) || null;
    const p = Promise.resolve(hit);
    p.select = () => p; p.lean = async () => hit;
    return p;
  },
  create: async (data) => { const t = asDoc({ ...data, _id: `th${threads.length + 1}` }); threads.push(t); return t; },
  findOneAndUpdate: async (q) => threads.find(t => t._id === q._id),
  updateOne: async () => {}
});
inject(fromRoot('src/models/mongo/ChatMessage'), {
  exists: async () => false,
  findOne: async () => null,
  find: () => chain([]),
  create: async (data) => { messages.push(data); return asDoc({ ...data, _id: `m${messages.length}` }); }
});
inject(fromRoot('src/models/mongo/CampaignDelivery'), { find: () => chain([]), updateMany: async () => {} });

// One member's integrations (MemberIntegration), enough of Mongo's updateOne for the service
let members = {};
const setPath = (obj, path, value) => {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] = o[k] || {};
  o[keys.at(-1)] = value;
};
inject(fromRoot('src/models/mongo/MemberIntegration'), {
  findOne: (q) => lean(() => (members[`${q.tenantId}:${q.memberKey}`] ? structuredClone(members[`${q.tenantId}:${q.memberKey}`]) : null)),
  updateOne: async (q, update) => {
    const key = `${q.tenantId}:${q.memberKey}`;
    const doc = members[key] || { tenantId: q.tenantId, memberKey: q.memberKey };
    for (const [path, value] of Object.entries(update.$set || {})) setPath(doc, path, value);
    for (const path of Object.keys(update.$unset || {})) delete doc[path];
    members[key] = doc;
  }
});
let settings = null;
inject(fromRoot('src/models/mongo/ChatSettings'), { findOne: () => lean(() => settings) });
inject(fromRoot('src/models/mongo/PaymentGateway'), { findOne: () => lean(null) }); // no payment gateway connected

inject('@prisma/client', {
  PrismaClient: class {
    constructor() {
      this.whatsAppChannel = { findUnique: async ({ where }) => CHANNELS[where.id] || null };
      this.contact = { findFirst: async () => null };
    }
  }
});
const record = (channel, name) => async (...args) => { sends.push({ channel, name, args }); return { messages: [{ id: `${channel}.${name}` }] }; };
inject(fromRoot('src/modules/meta/meta.service'), {
  sendText: record('meta', 'text'), sendMedia: record('meta', 'media'), sendButtons: record('meta', 'buttons'),
  sendList: record('meta', 'list'), sendLinkButton: record('meta', 'link'), sendLocation: record('meta', 'location')
});
inject(fromRoot('src/modules/social/social.sender'), {
  sendText: record('social', 'text'), sendMedia: record('social', 'media'), sendButtons: record('social', 'buttons'),
  sendList: record('social', 'list'), sendLinkButton: record('social', 'link')
});
inject(fromRoot('src/modules/billing/billing.service'), { checkLimit: async () => true, incrementUsage: async () => {} });
inject(fromRoot('src/modules/webhook/webhook.service'), { syncCrmContact: async () => null });
inject(fromRoot('src/modules/tickets/tickets.service'), {
  getActiveTicket: async () => null, autoCreateTicketIfNeeded: async () => ({ id: 'tk1' }), getRecentClosedUnratedTicket: async () => null
});
inject(fromRoot('src/modules/chat/chat.stage.service'), { applyEntryStage: async (tenantId, t) => t });
inject(fromRoot('src/modules/flows/flow.engine'), { wouldHandle: async () => false, handleInbound: async () => false });
inject(fromRoot('src/modules/workforce/hours.service'), { sendAwayMessageIfClosed: async () => {} });
inject(fromRoot('src/services/socket.service'), { emitToTenant() {} });
inject(fromRoot('src/utils/keyLock'), { withLock: async (key, fn) => fn() });
inject(fromRoot('src/config/redis'), { redisClient: { status: 'end' } }); // connect states kept in memory

const chatService = require(fromRoot('src/modules/chat/chat.service'));
const quick = require(fromRoot('src/modules/chat/chat.quick'));
const secretBox = require(fromRoot('src/utils/secretBox'));
const { GoogleService } = require(fromRoot('src/modules/integrations/google.service'));

beforeEach(() => {
  threads = [];
  messages = [];
  sends.length = 0;
  members = {};
  settings = null;
});

const conversation = (channelId) => {
  const t = asDoc({ _id: `th-${channelId}`, tenantId: 'T', channelId, contactPhone: channelId === 'fb' ? 'fb:1' : '966500000001', lastInboundAt: new Date() });
  threads.push(t);
  return t._id;
};

test('a question with buttons: reply buttons up to the channel\'s count, a list beyond it, a person\'s reply', async () => {
  const id = conversation('wa');
  const sent = await chatService.sendMessage('T', id, { interactive: { body: 'Which day suits you?', options: ['Sunday', 'Monday'] }, senderId: 'u1' });
  const call = sends.at(-1);
  assert.strictEqual(call.name, 'buttons');
  assert.deepStrictEqual(call.args[3].map(b => b.text), ['Sunday', 'Monday']);
  assert.strictEqual(sent.type, 'INTERACTIVE');
  assert.deepStrictEqual(sent.interactive.options.map(o => o.title), ['Sunday', 'Monday']);
  assert.strictEqual(sent.content, 'Which day suits you?\n• Sunday\n• Monday', 'the conversation keeps a readable text');
  assert.strictEqual(sent.isAutomated, false, 'written by a person: counts in response times');
  assert.strictEqual(sent.senderId, 'u1');

  await chatService.sendMessage('T', id, { interactive: { body: 'Pick a branch', options: ['A', 'B', 'C', 'D'], buttonLabel: 'Branches' } });
  assert.strictEqual(sends.at(-1).name, 'list', 'four choices are a list on WhatsApp');
  assert.strictEqual(sends.at(-1).args[4], 'Branches');
});

test('a link button and a place: WhatsApp draws them, Messenger gets the map as a link', async () => {
  const wa = conversation('wa');
  const link = await chatService.sendMessage('T', wa, { interactive: { body: 'Our meeting on Sunday 3 pm', link: { text: 'Join the meeting', url: 'https://meet.google.com/abc-defg-hij' } } });
  assert.deepStrictEqual(sends.at(-1).args.slice(2, 5), ['Our meeting on Sunday 3 pm', 'Join the meeting', 'https://meet.google.com/abc-defg-hij']);
  assert.deepStrictEqual(link.interactive.link, { text: 'Join the meeting', url: 'https://meet.google.com/abc-defg-hij' });

  const pin = await chatService.sendMessage('T', wa, { location: { latitude: 24.7136, longitude: 46.6753, name: 'Riyadh branch', address: 'King Fahd Rd' } });
  assert.strictEqual(sends.at(-1).name, 'location');
  assert.deepStrictEqual(sends.at(-1).args.slice(2), [24.7136, 46.6753, 'Riyadh branch', 'King Fahd Rd']);
  assert.strictEqual(pin.type, 'LOCATION');
  assert.match(pin.content, /maps\.google\.com\/\?q=24\.7136,46\.6753/);

  const fb = conversation('fb');
  await chatService.sendMessage('T', fb, { location: { latitude: 24.7136, longitude: 46.6753, name: 'Riyadh branch' } });
  assert.strictEqual(sends.at(-1).channel, 'social');
  assert.strictEqual(sends.at(-1).name, 'text', 'Messenger has no map pin: a Google Maps link');
  assert.match(sends.at(-1).args[2], /📍 Riyadh branch\nhttps:\/\/maps\.google\.com/);
});

test('quick actions are checked before anything is sent', async () => {
  const id = conversation('wa');
  const refuses = (payload, pattern) => assert.rejects(chatService.sendMessage('T', id, payload), (e) => e.status === 400 && pattern.test(e.message));
  await refuses({ interactive: { body: '', options: ['A'] } }, /message text/);
  await refuses({ interactive: { body: 'Hi', options: [] } }, /at least one button/);
  await refuses({ interactive: { body: 'Hi', options: ['This title is far too long for WhatsApp'] } }, /up to 20/);
  await refuses({ interactive: { body: 'Hi', options: ['Yes', 'Yes'] } }, /same text/);
  await refuses({ interactive: { body: 'Hi', options: Array.from({ length: 11 }, (_, i) => `Option ${i}`) } }, /up to 10 choices/);
  await refuses({ interactive: { body: 'Hi', link: { text: 'Open', url: 'javascript:alert(1)' } } }, /http/);
  await refuses({ location: { latitude: 200, longitude: 10 } }, /latitude/);
  assert.strictEqual(sends.length, 0, 'nothing reached Meta');
  assert.strictEqual(messages.length, 0, 'nothing was kept');

  // A team note stays a team note, whatever else the request says
  await chatService.sendMessage('T', id, { content: 'note', isInternal: true, interactive: { body: 'Hi', options: ['A'] } });
  assert.strictEqual(sends.length, 0);
  assert.strictEqual(messages.at(-1).type, 'INTERNAL_NOTE');
});

test('a place the customer shares on WhatsApp is kept with its map link', async () => {
  await chatService.handleIncomingMessage('T', 'wa', '966500000002', 'Sara', { id: 'wamid.loc', type: 'location', location: { latitude: 21.5433, longitude: 39.1728, name: 'Home' } });
  const kept = messages.at(-1);
  assert.strictEqual(kept.type, 'LOCATION');
  assert.deepStrictEqual(kept.location, { latitude: 21.5433, longitude: 39.1728, name: 'Home', address: null });
  assert.match(kept.content, /maps\.google\.com\/\?q=21\.5433,39\.1728/);
});

test('places from Google Maps links and coordinates', async () => {
  assert.deepStrictEqual(quick.placeFromText('24.7136, 46.6753'), { latitude: 24.7136, longitude: 46.6753, name: null });
  assert.deepStrictEqual(
    quick.placeFromText('https://www.google.com/maps/place/Kingdom+Centre/@24.711,46.674,17z/data=!3m1!4b1!4m6!3m5!8m2!3d24.7114!4d46.6744'),
    { latitude: 24.7114, longitude: 46.6744, name: 'Kingdom Centre' }, 'the place pin, not the map center'
  );
  assert.deepStrictEqual(quick.placeFromText('https://maps.google.com/?q=21.4858%2C39.1925'), { latitude: 21.4858, longitude: 39.1925, name: null });
  assert.strictEqual(quick.placeFromText('https://example.com/nothing'), null);

  // Short links are followed through Google's own addresses only
  const hops = { 'https://maps.app.goo.gl/abc': 'https://www.google.com/maps/place/Shop/@24.1,46.2,15z' };
  const http = { get: async (url) => ({ headers: { location: hops[url] } }) };
  assert.deepStrictEqual(await quick.resolvePlace('https://maps.app.goo.gl/abc', { http }), { latitude: 24.1, longitude: 46.2, name: 'Shop' });
  const elsewhere = { get: async () => ({ headers: { location: 'https://evil.example/@1,2' } }) };
  await assert.rejects(quick.resolvePlace('https://maps.app.goo.gl/x', { http: elsewhere }), (e) => e.status === 400);
  await assert.rejects(quick.resolvePlace('https://evil.example/maps', { http }), (e) => e.status === 400, 'other sites are never fetched');
});

test('secrets are sealed with the server key and refuse to open when changed', () => {
  const box = secretBox.seal('refresh-123');
  assert.notStrictEqual(box, 'refresh-123');
  assert.strictEqual(secretBox.open(box), 'refresh-123');
  const parts = box.split('.');
  parts[3] = Buffer.from('other').toString('base64url');
  assert.throws(() => secretBox.open(parts.join('.')));
});

// ─── Google ──────────────────────────────────────────────────────────────────────────────────────

const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.y`;
function fakeGoogle({ scope = 'openid email https://www.googleapis.com/auth/calendar.events', refreshError = null } = {}) {
  const log = [];
  let n = 0;
  const http = {
    post: async (url, body) => {
      log.push({ url, body: Object.fromEntries(new URLSearchParams(body)) });
      if (url.includes('/revoke')) return { data: {} };
      const form = Object.fromEntries(new URLSearchParams(body));
      if (form.grant_type === 'refresh_token') {
        if (refreshError) throw { response: { status: 400, data: { error: refreshError } } };
        return { data: { access_token: `access-${++n}`, expires_in: 3600 } };
      }
      return { data: { access_token: 'access-0', refresh_token: 'refresh-0', expires_in: 3600, scope, id_token: idToken('agent@shop.sa') } };
    },
    request: async (req) => {
      log.push(req);
      if (req.headers.Authorization === 'Bearer stale') throw { response: { status: 401, data: { error: { message: 'Invalid Credentials' } } } };
      return { data: { id: 'ev1', htmlLink: 'https://calendar.google.com/event?eid=1', hangoutLink: 'https://meet.google.com/abc-defg-hij' } };
    }
  };
  return { http, log };
}

test('Google: each member connects their own account; the tokens are encrypted', async () => {
  process.env.GOOGLE_CLIENT_ID = 'cid';
  process.env.GOOGLE_CLIENT_SECRET = 'secret';
  const { http } = fakeGoogle();
  const google = new GoogleService({ http });

  const { url } = await google.connectUrl('T', 'u1');
  const params = new URL(url).searchParams;
  assert.match(params.get('scope'), /calendar\.events/);
  assert.strictEqual(params.get('access_type'), 'offline');
  assert.strictEqual(params.get('redirect_uri'), 'http://localhost/google-connected');

  const state = params.get('state');
  await assert.rejects(google.finishConnect('T', 'u2', { code: 'c', state }), (e) => e.code === 'SESSION_EXPIRED', 'another member cannot use it');
  const again = new URL((await google.connectUrl('T', 'u1')).url).searchParams.get('state');
  assert.deepStrictEqual(await google.finishConnect('T', 'u1', { code: 'c', state: again }), { connected: true, email: 'agent@shop.sa' });

  const kept = members['T:u1'].google;
  assert.ok(!JSON.stringify(kept).includes('refresh-0'), 'the refresh token is not kept in clear');
  assert.strictEqual(secretBox.open(kept.refreshToken), 'refresh-0');
  assert.deepStrictEqual(await google.status('T', 'u1'), { available: true, connected: true, email: 'agent@shop.sa' });
  assert.strictEqual((await google.status('T', 'u2')).connected, false);
});

test('Google: refuses an authorization without the calendar', async () => {
  const google = new GoogleService({ http: fakeGoogle({ scope: 'openid email' }).http });
  const state = new URL((await google.connectUrl('T', 'u1')).url).searchParams.get('state');
  await assert.rejects(google.finishConnect('T', 'u1', { code: 'c', state }), (e) => e.code === 'GOOGLE_SCOPE_MISSING');
  assert.strictEqual(members['T:u1'], undefined);
});

test('Google Meet: created in the member\'s calendar, renewing an expired or refused token once', async () => {
  const { http, log } = fakeGoogle();
  const google = new GoogleService({ http });
  members['T:u1'] = { google: { email: 'a@b.c', refreshToken: secretBox.seal('refresh-0'), accessToken: secretBox.seal('stale'), expiresAt: new Date(Date.now() + 3600e3) } };

  const start = new Date('2026-12-01T12:00:00Z');
  const made = await google.createMeet('T', 'u1', { title: 'Demo', start, end: new Date(start.getTime() + 30 * 60e3), timeZone: 'Asia/Riyadh', description: 'd', attendeeEmail: 'customer@x.com' });
  assert.deepStrictEqual(made, { url: 'https://meet.google.com/abc-defg-hij', eventUrl: 'https://calendar.google.com/event?eid=1' });

  const posts = log.filter(r => r.method === 'post');
  assert.strictEqual(posts.length, 2, 'refused once with the stale token, then sent with a renewed one');
  assert.strictEqual(posts[1].headers.Authorization, 'Bearer access-1');
  assert.match(posts[1].url, /conferenceDataVersion=1&sendUpdates=all/);
  assert.strictEqual(posts[1].data.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet');
  assert.deepStrictEqual(posts[1].data.attendees, [{ email: 'customer@x.com' }]);
  assert.strictEqual(posts[1].data.start.timeZone, 'Asia/Riyadh');
  assert.strictEqual(secretBox.open(members['T:u1'].google.accessToken), 'access-1', 'the renewed token is kept, encrypted');
});

test('Google Meet: when Google ended the authorization, the member is asked to connect again', async () => {
  const google = new GoogleService({ http: fakeGoogle({ refreshError: 'invalid_grant' }).http });
  members['T:u1'] = { google: { email: 'a@b.c', refreshToken: secretBox.seal('refresh-0'), accessToken: null, expiresAt: null } };
  const start = new Date(Date.now() + 3600e3);
  await assert.rejects(google.createMeet('T', 'u1', { title: 'x', start, end: start, timeZone: 'UTC' }), (e) => e.code === 'GOOGLE_RECONNECT' && e.status === 409);
  assert.strictEqual(members['T:u1'].google, undefined, 'the dead connection is removed');
  await assert.rejects(google.createMeet('T', 'u9', { title: 'x', start, end: start, timeZone: 'UTC' }), (e) => e.code === 'GOOGLE_NOT_CONNECTED');
});

test('meeting links: an instant room, the member\'s own room, and the time checks', async () => {
  const actions = require(fromRoot('src/modules/chat/chat.actions.service'));
  settings = { timezone: 'Asia/Dubai', places: [] };

  const instant = await actions.createMeeting('T', 'u1', { provider: 'instant', durationMin: 45 });
  assert.match(instant.url, /^https:\/\/meet\.jit\.si\/Wakeel-[A-Za-z0-9]{12}$/);
  assert.strictEqual(instant.timeZone, 'Asia/Dubai');
  assert.strictEqual(instant.end - instant.start, 45 * 60e3);
  assert.notStrictEqual((await actions.createMeeting('T', 'u1', { provider: 'instant' })).url, instant.url, 'a new room each time');

  await assert.rejects(actions.createMeeting('T', 'u1', { provider: 'personal' }), (e) => e.code === 'NO_MEETING_LINK');
  await assert.rejects(actions.saveMeetingLink('T', 'u1', 'zoom.us/j/1'), (e) => e.status === 400);
  await actions.saveMeetingLink('T', 'u1', 'https://zoom.us/j/123456789');
  assert.strictEqual((await actions.createMeeting('T', 'u1', { provider: 'personal' })).url, 'https://zoom.us/j/123456789');
  assert.strictEqual((await actions.config('T', 'u1')).meetingLink, 'https://zoom.us/j/123456789');
  assert.deepStrictEqual((await actions.config('T', 'u1')).payments, { connected: false }, 'the composer knows no gateway is connected');

  await assert.rejects(actions.createMeeting('T', 'u1', { provider: 'instant', start: '2020-01-01T00:00:00Z' }), (e) => /passed/.test(e.message));
  await assert.rejects(actions.createMeeting('T', 'u1', { provider: 'zoom' }), (e) => e.status === 400);
  await assert.rejects(actions.createMeeting('T', null, { provider: 'google' }), (e) => e.status === 400, 'an API key has no Google account');
});
