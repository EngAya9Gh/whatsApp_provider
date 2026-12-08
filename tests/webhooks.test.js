// Signed public webhooks (src/modules/webhooks): message.received from every channel (an API channel too),
// message.sent (the team's replies on any channel), message.status,
// conversation.opened / assigned / unassigned / closed / reopened / rated / summarized from every path, the signature, deliveries with retries and the log, an
// endpoint disabled after a long run of failures, endpoint management, and the URL safety checks.
// Needs MongoDB (TEST_MONGO_URL). Prisma, Meta and the queue are in-memory stand-ins; deliveries go to a
// local HTTP server. Secrets are generated at run time (no key-shaped strings in this file).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { inject, fromRoot, mongoUrl, skipUnless } = require('./helpers/env');
const { createFakePrisma } = require('./helpers/fakePrisma');

const skip = skipUnless('TEST_MONGO_URL');
process.env.WEBHOOKS_ALLOW_PRIVATE = 'true';

// ── Data and fakes ──
const T = 'T';
// An API key of account API_T, made at run time (only its hash is stored, as in the app)
const crypto = require('crypto');
const RAW_KEY = crypto.randomBytes(16).toString('hex');
const API_TOKEN = ['sk', RAW_KEY].join('_');
const db = {
  whatsAppChannel: [
    { id: 'ch1', tenantId: T, providerType: 'META_CLOUD', phoneNumber: '966511111111', name: 'Sales', status: 'CONNECTED' },
    { id: 'web1', tenantId: T, providerType: 'WEBCHAT', name: 'Website', status: 'CONNECTED', settings: {} },
    { id: 'ig1', tenantId: T, providerType: 'INSTAGRAM', name: 'shop.sa', status: 'CONNECTED' },
    { id: 'tt1', tenantId: T, providerType: 'TIKTOK', name: 'shop_tt', status: 'CONNECTED' },
    { id: 'api1', tenantId: T, providerType: 'API', name: 'App', status: 'CONNECTED', settings: { enabled: true } },
    { id: 'qr1', tenantId: T, providerType: 'BAILEYS', phoneNumber: '966522222222', name: '', status: 'CONNECTED', createdAt: new Date(1) },
    { id: 'route1', tenantId: T, providerType: 'META_CLOUD', phoneNumber: '966533333333', name: 'Routed', status: 'CONNECTED' },
    { id: 'team1', tenantId: T, providerType: 'META_CLOUD', phoneNumber: '966544444444', name: 'Team only', status: 'CONNECTED' }
  ],
  tenant: [
    { id: T, name: 'Shop', customFeatures: { ticketSettings: { autoCreateTickets: true, ratingEnabled: false } } },
    { id: 'OTHER', customFeatures: {} },
    { id: 'API_T', name: 'Partner shop', isActive: true, plan: 'PRO', customFeatures: { API_ACCESS: true } }
  ],
  apiKey: [{ id: 'k1', tenantId: 'API_T', keyHash: crypto.createHash('sha256').update(RAW_KEY).digest('hex'), isActive: true }],
  planSetting: [],
  subUser: [
    { id: 'A', tenantId: T, name: 'Ahmed', isActive: true, email: 'a@x' },
    { id: 'B', tenantId: T, name: 'Batoul', isActive: true, email: 'b@x' }
  ],
  ticket: [],
  ticketCategory: []
};
inject('@prisma/client', { PrismaClient: createFakePrisma(db) });
inject(fromRoot('src/modules/meta/meta.service'), {
  sendText: async () => ({ messages: [{ id: `w${Date.now()}` }] }),
  sendButtons: async () => ({ messages: [{ id: `wb${Date.now()}` }] }),
  sendList: async () => ({ messages: [{ id: `wl${Date.now()}` }] }),
  sendTemplate: async () => ({ messages: [{ id: `wt${Date.now()}` }] })
});
inject(fromRoot('src/modules/billing/billing.service'), { checkLimit: async () => true, incrementUsage: async () => {} });
// The older CRM webhook keeps its own path; here it only has to stay quiet
inject(fromRoot('src/modules/webhook/webhook.service'), { syncCrmContact: async () => null, syncCrmTicket: async () => null, sendTicketRated: async () => null });
// The AI summary after a close: none, unless a test asks for one
const ai = { summarizeTicket: async () => null };
inject(fromRoot('src/modules/ai/ai.service'), ai);

const mongoose = require(fromRoot('node_modules/mongoose'));
const chatService = require(fromRoot('src/modules/chat/chat.service'));
const ticketsService = require(fromRoot('src/modules/tickets/tickets.service'));
const ticketsController = require(fromRoot('src/modules/tickets/tickets.controller'));
const teamService = require(fromRoot('src/modules/workforce/team.service'));
const flowEngine = require(fromRoot('src/modules/flows/flow.engine'));
const ChatThread = require(fromRoot('src/models/mongo/ChatThread'));
const WebhookEndpoint = require(fromRoot('src/models/mongo/WebhookEndpoint'));
const WebhookDelivery = require(fromRoot('src/models/mongo/WebhookDelivery'));
const events = require(fromRoot('src/modules/webhooks/webhook.events'));
const delivery = require(fromRoot('src/modules/webhooks/webhook.delivery'));
const endpoints = require(fromRoot('src/modules/webhooks/webhook.endpoints'));
const signature = require(fromRoot('src/modules/webhooks/webhook.signature'));
const urlCheck = require(fromRoot('src/modules/webhooks/webhook.url'));

// The queue: jobs are kept here and run by runQueued()
let queued = [];
delivery.setQueue({ addBulk: async (jobs) => { queued.push(...jobs); } });
async function runQueued({ attemptsMade = 0, attempts = delivery.MAX_ATTEMPTS } = {}) {
  const jobs = queued;
  queued = [];
  const out = [];
  for (const j of jobs) {
    try { out.push(await delivery.processJob({ data: j.data, attemptsMade, opts: { attempts } })); } catch (e) { out.push({ thrown: e.message }); }
  }
  return out;
}

// The receiving system
const received = [];
let reply = { status: 200, body: 'ok', delayMs: 0 };
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    received.push({ path: req.url, headers: req.headers, body });
    setTimeout(() => { res.statusCode = reply.status; res.end(reply.body); }, reply.delayMs);
  });
});
let base;

// ── Helpers ──
let seq = 0;
const wamid = () => `wamid.wh${++seq}`;
const meta = (phone, body, id = wamid()) => chatService.handleIncomingMessage(T, 'ch1', phone, 'Sara', { id, type: 'text', text: { body } });
const eventsOf = async (endpointId, type) => (await WebhookDelivery.find({ endpointId: String(endpointId), ...(type && { eventType: type }) }).sort({ createdAt: 1, _id: 1 }).lean()).map(d => d.payload);
const lastEvent = async (endpointId, type) => (await eventsOf(endpointId, type)).pop();
const ticketOfThread = (threadId) => db.ticket.find(t => t.threadId === String(threadId) && ['OPEN', 'PENDING'].includes(t.status));
let all; // endpoint receiving every event
let onlyMessages; // message.received only
let off; // disabled
let stranger; // another account

before(async () => {
  if (skip) return;
  await mongoose.connect(mongoUrl('webhooks'));
  await mongoose.connection.db.dropDatabase();
  await Promise.all(mongoose.modelNames().map(n => mongoose.model(n).init()));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  all = await endpoints.create(T, { url: `${base}/all`, description: 'partner bot' }, { via: 'API', by: 'api' });
  onlyMessages = await endpoints.create(T, { url: `${base}/messages`, events: ['message.received'] });
  off = await endpoints.create(T, { url: `${base}/off`, enabled: false });
  stranger = await endpoints.create('OTHER', { url: `${base}/other` });
  await teamService.createTeam(T, { name: 'Routing team', memberIds: ['A'], channelIds: ['route1'], routing: { onlyOnShift: false } });
  await teamService.createTeam(T, { name: 'Manual team', memberIds: ['A', 'B'], channelIds: ['team1'], routing: { mode: 'MANUAL' } });
});

after(async () => {
  server.close();
  if (skip) return;
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

// ── Signature ──

test('the signature: Stripe-style header, checked against the raw body, the secret and the time', () => {
  const secret = signature.generateSecret();
  const other = signature.generateSecret();
  const body = JSON.stringify({ id: 'evt_1', type: 'message.received', data: { text: 'مرحبا' } });
  const header = signature.signatureHeader(secret, body);
  assert.match(header, /^t=\d+,v1=[0-9a-f]{64}$/);
  assert.ok(signature.verifySignature(header, body, secret));
  assert.ok(!signature.verifySignature(header, body.replace('مرحبا', 'hello'), secret), 'a changed body fails');
  assert.ok(!signature.verifySignature(header, body, other), 'another secret fails');
  assert.ok(!signature.verifySignature(header, body, secret, { now: Date.now() + 10 * 60e3 }), 'an old timestamp fails (replay)');
  // Rotation: both secrets sign, the receiver may hold either
  const both = signature.signatureHeader([secret, other], body);
  assert.strictEqual(both.split(',').length, 3);
  assert.ok(signature.verifySignature(both, body, secret) && signature.verifySignature(both, body, other));
  // The documented recipe, by hand
  const [, t] = header.match(/t=(\d+)/);
  const crypto = require('crypto');
  assert.ok(header.includes(`v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`));
});

test('URLs: https and public addresses only (Wakeel never calls into its own network)', async () => {
  process.env.WEBHOOKS_ALLOW_PRIVATE = 'false';
  try {
    assert.strictEqual(urlCheck.validateEndpointUrl(' https://bot.partner.com/hooks/wakeel#x '), 'https://bot.partner.com/hooks/wakeel');
    for (const bad of ['http://bot.partner.com', 'https://127.0.0.1/x', 'https://10.0.0.5', 'https://169.254.169.254/latest/meta-data', 'https://[::1]:8080', 'https://[::ffff:127.0.0.1]', 'https://localhost:3000', 'https://redis.internal', 'https://intranet', 'ftp://x.com', 'https://u:p@x.com']) {
      assert.throws(() => urlCheck.validateEndpointUrl(bad), (e) => e.status === 400, bad);
    }
    // A public name that resolves inside is refused at connection time
    const err = await new Promise(resolve => urlCheck.safeLookup('localhost', {}, (e) => resolve(e)));
    assert.strictEqual(err?.code, 'EPRIVATE');
  } finally {
    process.env.WEBHOOKS_ALLOW_PRIVATE = 'true';
  }
});

// ── Endpoints ──

test('endpoints: the secret is shown once, events are checked, one URL once, up to 10', { skip }, async () => {
  assert.match(all.secret, /^wsec_[A-Za-z0-9_-]{43}$/);
  assert.deepStrictEqual(all.events, ['*']);
  assert.strictEqual(all.createdVia, 'API');
  const listed = await endpoints.list(T);
  assert.strictEqual(listed.length, 3, 'other accounts\' endpoints are not listed');
  assert.ok(listed.every(e => !('secret' in e) && e.secretHint), 'never the secret again');
  const stored = await WebhookEndpoint.findById(all.id).lean();
  assert.ok(!stored.secret.includes(all.secret), 'kept encrypted');

  await assert.rejects(endpoints.create(T, { url: `${base}/all` }), (e) => e.status === 409 && e.code === 'ENDPOINT_EXISTS' && e.data.id === all.id);
  await assert.rejects(endpoints.create(T, { url: `${base}/x`, events: ['message.deleted'] }), (e) => e.status === 400 && e.code === 'INVALID_EVENTS');
  await assert.rejects(endpoints.create(T, { url: `${base}/x`, events: [] }), (e) => e.status === 400);
  await assert.rejects(endpoints.get(T, stranger.id), (e) => e.status === 404, 'another account\'s endpoint');
  await assert.rejects(endpoints.get(T, 'not-an-id'), (e) => e.status === 404);

  const extra = [];
  for (let i = 0; i < 7; i++) extra.push(await endpoints.create(T, { url: `${base}/extra${i}`, events: ['conversation.closed'] }));
  await assert.rejects(endpoints.create(T, { url: `${base}/eleven` }), (e) => e.code === 'TOO_MANY_ENDPOINTS');
  for (const e of extra) await endpoints.remove(T, e.id);
});

// ── message.received ──

test('message.received from WhatsApp (Meta): one envelope, the conversation, ticket, channel, contact and message', { skip }, async () => {
  await meta('966500000001', 'متى يصل طلبي؟');
  const thread = await ChatThread.findOne({ tenantId: T, channelId: 'ch1', contactPhone: '966500000001' }).lean();
  const evt = await lastEvent(all.id, 'message.received');
  assert.match(evt.id, /^evt_[0-9a-f]{24}$/);
  assert.strictEqual(evt.type, 'message.received');
  assert.strictEqual(evt.account_id, T);
  assert.ok(!Number.isNaN(Date.parse(evt.created_at)));
  assert.strictEqual(evt.data.thread_id, String(thread._id));
  assert.strictEqual(evt.data.ticket_id, ticketOfThread(thread._id).id);
  assert.deepStrictEqual(evt.data.channel, { id: 'ch1', type: 'whatsapp', name: 'Sales' });
  assert.deepStrictEqual(evt.data.contact, { address: '966500000001', phone: '966500000001', name: 'Sara', user_id: null });
  assert.strictEqual(evt.data.message.type, 'text');
  assert.strictEqual(evt.data.message.text, 'متى يصل طلبي؟');
  assert.match(evt.data.message.external_id, /^wamid\./);
  assert.strictEqual(evt.data.assignee, null);
  assert.strictEqual(evt.data.flow_handled, false);
  for (const key of ['media_url', 'mime_type', 'interactive_id', 'location']) assert.ok(key in evt.data.message && evt.data.message[key] === null, key);

  // Same event, same id, to every endpoint that takes it; not to a disabled one nor another account
  assert.strictEqual((await lastEvent(onlyMessages.id, 'message.received')).id, evt.id);
  assert.strictEqual((await eventsOf(off.id)).length, 0);
  assert.strictEqual((await eventsOf(stranger.id)).length, 0);

  // Meta delivering it twice: one event
  const before = (await eventsOf(all.id, 'message.received')).length;
  await meta('966500000001', 'مكرر', 'wamid.twice');
  await meta('966500000001', 'مكرر', 'wamid.twice');
  assert.strictEqual((await eventsOf(all.id, 'message.received')).length, before + 1);
});

test('message.received: media, buttons and locations keep their details', { skip }, async () => {
  await chatService.handleIncomingMessage(T, 'ch1', '966500000002', 'Omar', { id: wamid(), type: 'image', image: { id: 'MEDIA1', mime_type: 'image/jpeg', caption: 'الفاتورة' } });
  let m = (await lastEvent(all.id, 'message.received')).data.message;
  assert.strictEqual(m.type, 'image');
  assert.strictEqual(m.text, 'الفاتورة');
  assert.strictEqual(m.mime_type, 'image/jpeg');
  assert.strictEqual(m.media_url, `${process.env.APP_URL}/api/v1/chat/media/MEDIA1?channelId=ch1`, 'a full URL, fetched with the API key');

  await chatService.handleIncomingMessage(T, 'ch1', '966500000002', 'Omar', { id: wamid(), type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'track_order', title: 'تتبع الطلب' } } });
  m = (await lastEvent(all.id, 'message.received')).data.message;
  assert.deepStrictEqual([m.type, m.text, m.interactive_id], ['interactive', 'تتبع الطلب', 'track_order']);

  await chatService.handleIncomingMessage(T, 'ch1', '966500000002', 'Omar', { id: wamid(), type: 'location', location: { latitude: 24.7136, longitude: 46.6753, name: 'المكتب' } });
  m = (await lastEvent(all.id, 'message.received')).data.message;
  assert.strictEqual(m.type, 'location');
  assert.deepStrictEqual(m.location, { latitude: 24.7136, longitude: 46.6753, name: 'المكتب', address: null });
});

test('message.received from the website widget, Instagram and TikTok: same envelope, the channel says which', { skip }, async () => {
  await chatService.receiveMessage(T, 'web1', { address: 'web:visitor1', name: 'Visitor', phone: null, info: { phone: '966500000003', email: 'v@x.sa' } }, { id: 'webmsg-1', type: 'TEXT', content: 'hello from the site' });
  let evt = await lastEvent(all.id, 'message.received');
  assert.deepStrictEqual(evt.data.channel, { id: 'web1', type: 'webchat', name: 'Website' });
  assert.deepStrictEqual(evt.data.contact, { address: 'web:visitor1', phone: '966500000003', name: 'Visitor', user_id: null }, 'the phone the visitor left');

  await chatService.receiveMessage(T, 'ig1', { address: 'ig:178414', name: 'insta_user', phone: null }, { id: 'igmid.1', type: 'TEXT', content: 'price?' });
  evt = await lastEvent(all.id, 'message.received');
  assert.deepStrictEqual(evt.data.channel, { id: 'ig1', type: 'instagram', name: 'shop.sa' });
  assert.deepStrictEqual(evt.data.contact, { address: 'ig:178414', phone: null, name: 'insta_user', user_id: null });
  assert.strictEqual(evt.data.message.external_id, 'igmid.1');

  await chatService.receiveMessage(T, 'tt1', { address: 'tt:conv9', name: 'tiktoker', phone: null }, { id: 'tt.1', type: 'TEXT', content: 'hi' });
  evt = await lastEvent(all.id, 'message.received');
  assert.strictEqual(evt.data.channel.type, 'tiktok');
});

test('an API channel: the customer\'s message, and the team\'s replies as message.sent, with the customer\'s id in your system', { skip }, async () => {
  const apiChannels = require(fromRoot('src/modules/apichannel/apichannel.service'));
  const res = await apiChannels.receive(T, 'api1', { user: { id: 'cust-9', name: 'Huda', attributes: { plan: 'Pro' } }, text: 'invoice?', message_id: 'm-1' });
  let evt = await lastEvent(all.id, 'message.received');
  assert.deepStrictEqual(evt.data.channel, { id: 'api1', type: 'api', name: 'App' });
  assert.deepStrictEqual(evt.data.contact, { address: 'api:cust-9', phone: null, name: 'Huda', user_id: 'cust-9' });
  assert.strictEqual(evt.data.message.external_id, 'apiin.api1.m-1');
  assert.strictEqual(evt.data.thread_id, res.thread_id);

  // A person replies in Live Chat: nothing goes to a platform, the business's server gets message.sent
  await chatService.sendMessage(T, res.thread_id, { content: 'We are checking it', type: 'text', senderId: 'A' });
  evt = await lastEvent(all.id, 'message.sent');
  assert.deepStrictEqual(evt.data.channel, { id: 'api1', type: 'api', name: 'App' });
  assert.deepStrictEqual(evt.data.contact, { address: 'api:cust-9', phone: null, name: 'Huda', user_id: 'cust-9' });
  assert.match(evt.data.message.external_id, /^api\.[0-9a-f]{16}$/);
  assert.deepStrictEqual([evt.data.message.type, evt.data.message.text, evt.data.message.sent_by, evt.data.message.agent], ['text', 'We are checking it', 'agent', { id: 'A', name: 'Ahmed' }]);
  assert.strictEqual(evt.data.thread_id, res.thread_id);
  assert.ok(evt.data.ticket_id, 'the conversation\'s ticket');

  // A flow question: buttons for the product to show; the answer comes back with interactive_id
  await chatService.sendInteractiveMessage(T, res.thread_id, { body: 'Which invoice?', options: [{ id: 'F:q:1', title: 'November' }, { id: 'F:q:2', title: 'October' }], source: 'FLOW' });
  evt = await lastEvent(all.id, 'message.sent');
  assert.deepStrictEqual([evt.data.message.type, evt.data.message.text, evt.data.message.sent_by, evt.data.message.agent], ['interactive', 'Which invoice?', 'bot', null]);
  assert.deepStrictEqual(evt.data.message.options, [{ id: 'F:q:1', title: 'November' }, { id: 'F:q:2', title: 'October' }]);

  // A team note goes to nobody; an endpoint that takes only message.received gets no replies
  const before = (await eventsOf(all.id, 'message.sent')).length;
  await chatService.sendMessage(T, res.thread_id, { content: 'internal', type: 'text', isInternal: true, senderId: 'A' });
  assert.strictEqual((await eventsOf(all.id, 'message.sent')).length, before);
  assert.strictEqual((await eventsOf(onlyMessages.id, 'message.sent')).length, 0);
});

test('message.sent from any channel: a WhatsApp reply too', { skip }, async () => {
  await meta('966500000090', 'hello');
  const thread = await ChatThread.findOne({ tenantId: T, channelId: 'ch1', contactPhone: '966500000090' }).lean();
  await chatService.sendMessage(T, String(thread._id), { content: 'أهلاً', type: 'text' });
  const evt = await lastEvent(all.id, 'message.sent');
  assert.deepStrictEqual(evt.data.channel, { id: 'ch1', type: 'whatsapp', name: 'Sales' });
  assert.deepStrictEqual(evt.data.contact, { address: '966500000090', phone: '966500000090', name: 'Sara', user_id: null });
  assert.deepStrictEqual([evt.data.message.text, evt.data.message.sent_by, evt.data.message.agent], ['أهلاً', 'agent', null]);
  assert.match(evt.data.message.external_id, /^w\d+/);

  // Through the route: a reply sent with an API key (a partner's bot) says so; a dashboard request cannot claim it
  const chatController = require(fromRoot('src/modules/chat/chat.controller'));
  const reply = (req) => new Promise((resolve, reject) => chatController.sendMessage(
    { tenant: { id: T }, params: { threadId: String(thread._id) }, subUser: null, isSubUser: false, ...req },
    { json: resolve }, reject));
  await reply({ isApiKey: true, body: { content: 'موعدك غداً 10 صباحاً', type: 'text' } });
  let sent = await lastEvent(all.id, 'message.sent');
  assert.deepStrictEqual([sent.data.message.text, sent.data.message.sent_by, sent.data.message.agent], ['موعدك غداً 10 صباحاً', 'api', null]);
  await reply({ isApiKey: false, body: { content: 'من اللوحة', type: 'text', viaApi: true } });
  sent = await lastEvent(all.id, 'message.sent');
  assert.deepStrictEqual([sent.data.message.text, sent.data.message.sent_by], ['من اللوحة', 'agent']);
});

test('message.received from a WhatsApp QR number: no conversation id, groups / own / reactions left out', { skip }, async () => {
  const count = async () => (await eventsOf(all.id, 'message.received')).length;
  const before = await count();
  const evt = await events.qrMessageReceived(T, { key: { id: 'QR1', remoteJid: '966500000004@s.whatsapp.net', fromMe: false }, pushName: 'Khaled', messageTimestamp: 1764320000, message: { extendedTextMessage: { text: 'مرحبا من الباركود' } } });
  assert.ok(evt);
  assert.strictEqual(evt.data.thread_id, null);
  assert.strictEqual(evt.data.ticket_id, null);
  assert.deepStrictEqual(evt.data.channel, { id: 'qr1', type: 'whatsapp_qr', name: '966522222222' });
  assert.deepStrictEqual(evt.data.contact, { address: '966500000004', phone: '966500000004', name: 'Khaled', user_id: null });
  assert.strictEqual(evt.data.message.text, 'مرحبا من الباركود');
  assert.strictEqual(evt.data.message.timestamp, new Date(1764320000 * 1000).toISOString());
  // A number hidden behind a @lid id: the real number comes from remoteJidAlt
  const lid = await events.qrMessageReceived(T, { key: { id: 'QR2', remoteJid: '1234@lid', remoteJidAlt: '966500000005@s.whatsapp.net' }, message: { imageMessage: { caption: 'صورة', mimetype: 'image/jpeg' } } });
  assert.deepStrictEqual([lid.data.contact.phone, lid.data.message.type, lid.data.message.text], ['966500000005', 'image', 'صورة']);

  assert.strictEqual(await events.qrMessageReceived(T, { key: { id: 'QR3', remoteJid: '1203@g.us' }, message: { conversation: 'group chat' } }), null);
  assert.strictEqual(await events.qrMessageReceived(T, { key: { id: 'QR4', remoteJid: '966500000004@s.whatsapp.net', fromMe: true }, message: { conversation: 'ours' } }), null);
  assert.strictEqual(await events.qrMessageReceived(T, { key: { id: 'QR5', remoteJid: 'status@broadcast' }, message: { conversation: 'status' } }), null);
  assert.strictEqual(await events.qrMessageReceived(T, { key: { id: 'QR6', remoteJid: '966500000004@s.whatsapp.net' }, message: { reactionMessage: { text: '👍' } } }), null);
  assert.strictEqual(await count(), before + 2);
});

// ── conversation.* ──

test('conversation.assigned / unassigned: by hand, through the API, a "take", and who had it before', { skip }, async () => {
  await meta('966500000010', 'أريد موظفاً');
  const thread = await ChatThread.findOne({ tenantId: T, contactPhone: '966500000010' }).lean();
  const ticket = ticketOfThread(thread._id);

  await ticketsService.assignTicket(T, ticket.id, 'A', { actor: { key: 'owner', name: 'Owner' } });
  let evt = await lastEvent(all.id, 'conversation.assigned');
  assert.strictEqual(evt.data.thread_id, String(thread._id));
  assert.deepStrictEqual(evt.data.ticket, { id: ticket.id, number: ticket.ticketNumber, status: 'open', subject: ticket.subject });
  assert.deepStrictEqual(evt.data.assignee, { id: 'A', name: 'Ahmed' });
  assert.strictEqual(evt.data.via, 'manual');
  assert.deepStrictEqual(evt.data.channel, { id: 'ch1', type: 'whatsapp', name: 'Sales' });
  assert.strictEqual(evt.data.contact.phone, '966500000010');
  assert.strictEqual((await eventsOf(onlyMessages.id, 'conversation.assigned')).length, 0, 'only to endpoints that take it');

  // The next customer message says a person has the conversation
  await meta('966500000010', 'شكراً');
  assert.deepStrictEqual((await lastEvent(all.id, 'message.received')).data.assignee, { id: 'A', name: 'Ahmed' });

  // With an API key (the tickets API)
  const res = { status() { return this; }, json(b) { this.body = b; return this; } };
  await ticketsController.assignTicket({ tenant: { id: T }, params: { id: ticket.id }, body: { assignedToId: 'B' }, isSubUser: false, isApiKey: true }, res, (e) => { throw e; });
  evt = await lastEvent(all.id, 'conversation.assigned');
  assert.deepStrictEqual([evt.data.assignee.id, evt.data.via], ['B', 'api']);

  await ticketsService.assignTicket(T, ticket.id, null, { actor: { key: 'owner', name: 'Owner' } });
  evt = await lastEvent(all.id, 'conversation.unassigned');
  assert.strictEqual(evt.data.assignee, null);
  assert.deepStrictEqual(evt.data.previous_assignee, { id: 'B', name: 'Batoul' });

  // A team member takes it by opening the conversation
  await ticketsService.claimTicket(T, ticket.id, 'A', 'OPEN');
  evt = await lastEvent(all.id, 'conversation.assigned');
  assert.deepStrictEqual([evt.data.assignee.id, evt.data.via], ['A', 'open']);
});

test('conversation.assigned from the team\'s routing, and from a flow hand-off to a team nobody could take yet', { skip }, async () => {
  await chatService.handleIncomingMessage(T, 'route1', '966500000020', 'Lina', { id: wamid(), type: 'text', text: { body: 'hello' } });
  const routed = await lastEvent(all.id, 'conversation.assigned');
  assert.deepStrictEqual([routed.data.channel.id, routed.data.assignee?.id, routed.data.via], ['route1', 'A', 'routing']);
  assert.strictEqual(routed.data.team.name, 'Routing team');
  // The message that opened it already knows who has it
  const msg = await lastEvent(all.id, 'message.received');
  assert.deepStrictEqual(msg.data.assignee, { id: 'A', name: 'Ahmed' });

  // A flow hands the conversation to a team in manual mode: no person yet, the team has it
  await chatService.handleIncomingMessage(T, 'team1', '966500000021', 'Huda', { id: wamid(), type: 'text', text: { body: 'agent please' } });
  const thread = await ChatThread.findOne({ tenantId: T, channelId: 'team1', contactPhone: '966500000021' }).lean();
  const before = (await eventsOf(all.id, 'conversation.assigned')).length;
  await flowEngine._assign({ tenantId: T, channelId: 'team1', threadId: String(thread._id) }, { mode: 'TEAM' });
  const handed = await lastEvent(all.id, 'conversation.assigned');
  assert.strictEqual((await eventsOf(all.id, 'conversation.assigned')).length, before + 1);
  assert.strictEqual(handed.data.assignee, null);
  assert.strictEqual(handed.data.team.name, 'Manual team');
  assert.strictEqual(handed.data.via, 'flow');
});

test('conversation.closed and conversation.reopened: who did it, the resolution, the customer writing again', { skip }, async () => {
  await meta('966500000030', 'مشكلة في الدفع');
  const thread = await ChatThread.findOne({ tenantId: T, contactPhone: '966500000030' }).lean();
  const ticket = ticketOfThread(thread._id);
  await ticketsService.assignTicket(T, ticket.id, 'B', { actor: { key: 'owner', name: 'Owner' } });

  await ticketsService.closeTicket(T, ticket.id, { description: 'تم استرجاع المبلغ', sendRating: false, actor: { key: 'owner', name: 'Owner', api: true } });
  let evt = await lastEvent(all.id, 'conversation.closed');
  assert.deepStrictEqual([evt.data.ticket.status, evt.data.closed_by, evt.data.resolution], ['closed', 'api', 'تم استرجاع المبلغ']);
  assert.deepStrictEqual(evt.data.assignee, { id: 'B', name: 'Batoul' });

  // The customer writes again soon after: the same ticket opens again, with the person who had it
  await meta('966500000030', 'ما زالت المشكلة');
  evt = await lastEvent(all.id, 'conversation.reopened');
  assert.deepStrictEqual([evt.data.ticket.id, evt.data.ticket.status, evt.data.reopened_by], [ticket.id, 'open', 'customer']);
  assert.deepStrictEqual(evt.data.assignee, { id: 'B', name: 'Batoul' });

  await ticketsService.closeTicket(T, ticket.id, { sendRating: false, auto: true, description: 'لا رد' });
  assert.strictEqual((await lastEvent(all.id, 'conversation.closed')).data.closed_by, 'auto');
  await ticketsService.reopenTicket(T, ticket.id, { actor: { key: 'A', name: 'Ahmed' } });
  assert.strictEqual((await lastEvent(all.id, 'conversation.reopened')).data.reopened_by, 'agent');
});

test('conversation.opened: who opened it, and it comes before the routing\'s "assigned"', { skip }, async () => {
  // The customer\'s first message opens it; on a routed number "opened" is queued before "assigned"
  queued = [];
  await chatService.handleIncomingMessage(T, 'route1', '966500000050', 'Maha', { id: wamid(), type: 'text', text: { body: 'مرحبا' } });
  const thread = await ChatThread.findOne({ tenantId: T, channelId: 'route1', contactPhone: '966500000050' }).lean();
  const opened = await lastEvent(all.id, 'conversation.opened');
  assert.deepStrictEqual([opened.data.thread_id, opened.data.ticket.id, opened.data.ticket.status, opened.data.opened_by],
    [String(thread._id), ticketOfThread(thread._id).id, 'open', 'customer']);
  assert.deepStrictEqual(opened.data.contact, { address: '966500000050', phone: '966500000050', name: 'Maha', user_id: null });
  const order = queued.map(j => j.name);
  assert.ok(order.indexOf('conversation.opened') >= 0 && order.indexOf('conversation.opened') < order.indexOf('conversation.assigned'), order.join(', '));

  // Opened by a person, through the API, and by a flow\'s hand-off
  await ticketsService.closeTicket(T, ticketOfThread(thread._id).id, { sendRating: false, actor: { key: 'A', name: 'Ahmed' } });
  await ticketsService.createTicket(T, 'route1', String(thread._id), null, 'طلب جديد', null, { assignedToId: 'B', actor: { key: 'owner', name: 'Owner', api: true }, manual: true });
  let evt = await lastEvent(all.id, 'conversation.opened');
  assert.deepStrictEqual([evt.data.opened_by, evt.data.ticket.subject, evt.data.assignee?.id], ['api', 'طلب جديد', 'B']);

  await chatService.handleIncomingMessage(T, 'team1', '966500000051', 'Reem', { id: wamid(), type: 'text', text: { body: 'hi' } });
  const t2 = await ChatThread.findOne({ tenantId: T, channelId: 'team1', contactPhone: '966500000051' }).lean();
  await ticketsService.closeTicket(T, ticketOfThread(t2._id).id, { sendRating: false, actor: { key: 'A', name: 'Ahmed' } });
  await flowEngine._assign({ tenantId: T, channelId: 'team1', threadId: String(t2._id) }, { mode: 'TEAM' });
  evt = await lastEvent(all.id, 'conversation.opened');
  assert.deepStrictEqual([evt.data.thread_id, evt.data.opened_by], [String(t2._id), 'flow']);
});

test('conversation.rated and conversation.summarized: the rating (not a message), then the AI summary after the close', { skip }, async () => {
  ai.summarizeTicket = async () => 'سأل العميل عن طلب متأخر، وأعاد الفريق إرساله.';
  try {
    await meta('966500000060', 'طلبي متأخر');
    const thread = await ChatThread.findOne({ tenantId: T, channelId: 'ch1', contactPhone: '966500000060' }).lean();
    const ticket = ticketOfThread(thread._id);
    await ticketsService.closeTicket(T, ticket.id, { description: 'أُعيد الإرسال', sendRating: false, actor: { key: 'A', name: 'Ahmed' } });

    // The summary is written a moment after the close
    let summarized = null;
    for (let i = 0; i < 50 && !summarized; i++) {
      await new Promise(r => setTimeout(r, 20));
      summarized = (await eventsOf(all.id, 'conversation.summarized')).find(e => e.data.ticket.id === ticket.id);
    }
    assert.ok(summarized, 'conversation.summarized was sent');
    assert.deepStrictEqual([summarized.data.ticket.status, summarized.data.summary], ['closed', 'سأل العميل عن طلب متأخر، وأعاد الفريق إرساله.']);

    // The customer answers the rating request with a number: a rating, not a new message
    const messages = (await eventsOf(all.id, 'message.received')).length;
    await meta('966500000060', '5');
    const rated = await lastEvent(all.id, 'conversation.rated');
    assert.deepStrictEqual([rated.data.ticket.id, rated.data.rating, rated.data.thread_id], [ticket.id, 5, String(thread._id)]);
    assert.strictEqual((await eventsOf(all.id, 'message.received')).length, messages);
    assert.strictEqual(await events.conversationRated(T, ticket, { rating: 9 }), null, 'only 1 to 5');
  } finally {
    ai.summarizeTicket = async () => null;
  }
});

test('message.status: a Live Chat message, a message sent outside Live Chat, a failure, and what is not a status', { skip }, async () => {
  const ChatMessage = require(fromRoot('src/models/mongo/ChatMessage'));
  await meta('966500000070', 'شكراً');
  const thread = await ChatThread.findOne({ tenantId: T, channelId: 'ch1', contactPhone: '966500000070' }).lean();
  const sent = await ChatMessage.create({ threadId: thread._id, direction: 'OUTBOUND', type: 'TEXT', content: 'العفو', metaMessageId: 'wamid.status1', status: 'SENT', ticketId: ticketOfThread(thread._id).id });

  await events.messageStatus(T, { channelId: 'ch1', statusUpdate: { id: 'wamid.status1', status: 'read', recipient_id: '966500000070', timestamp: '1764495065' } });
  let evt = await lastEvent(all.id, 'message.status');
  assert.deepStrictEqual(evt.data, {
    thread_id: String(thread._id),
    ticket_id: ticketOfThread(thread._id).id,
    channel: { id: 'ch1', type: 'whatsapp', name: 'Sales' },
    contact: { address: '966500000070', phone: '966500000070', name: 'Sara', user_id: null },
    message: { id: String(sent._id), external_id: 'wamid.status1', status: 'read', error: null, timestamp: new Date(1764495065000).toISOString() }
  });

  // Sent with the API or a campaign: not in Live Chat, still reported by Meta\'s id, with Meta\'s reason
  await events.messageStatus(T, { channelId: 'ch1', statusUpdate: { id: 'wamid.api1', status: 'failed', recipient_id: '966500000071', errors: [{ code: 131026, title: 'Message undeliverable', error_data: { details: 'Not on WhatsApp' } }] } });
  evt = await lastEvent(all.id, 'message.status');
  assert.deepStrictEqual([evt.data.thread_id, evt.data.message.id, evt.data.message.external_id, evt.data.contact.phone], [null, null, 'wamid.api1', '966500000071']);
  assert.deepStrictEqual(evt.data.message.error, { code: 131026, title: 'Message undeliverable', message: 'Not on WhatsApp' });

  // Only the four statuses, and endpoints that did not ask for statuses get none
  const count = (await eventsOf(all.id, 'message.status')).length;
  assert.strictEqual(await events.messageStatus(T, { channelId: 'ch1', statusUpdate: { id: 'wamid.x', status: 'deleted' } }), null);
  assert.strictEqual(await events.messageStatus(T, { channelId: 'ch1', statusUpdate: { status: 'read' } }), null);
  assert.strictEqual((await eventsOf(all.id, 'message.status')).length, count);
  assert.strictEqual((await eventsOf(onlyMessages.id, 'message.status')).length, 0);
});

test('payment.paid / expired / canceled: the link, its order number, the conversation and the customer', { skip }, async () => {
  const PaymentLink = require(fromRoot('src/models/mongo/PaymentLink'));
  await meta('966500000040', 'أبغى أطلب العباية');
  const thread = await ChatThread.findOne({ tenantId: T, contactPhone: '966500000040' }).lean();
  const link = (await PaymentLink.create({
    tenantId: T, threadId: thread._id, provider: 'moyasar', providerId: 'inv-wh-1', live: true, url: 'https://checkout.example.com/inv-wh-1',
    amount: 249.5, currency: 'SAR', description: 'عباية سوداء', reference: '10452', status: 'paid',
    createdByName: 'Ahmed', expiresAt: new Date(Date.now() + 3 * 86400000), paidAt: new Date('2026-11-30T09:42:10Z')
  })).toObject();

  await events.paymentChanged(T, link);
  const evt = await lastEvent(all.id, 'payment.paid');
  assert.strictEqual(evt.type, 'payment.paid');
  assert.deepStrictEqual(
    [evt.data.payment.reference, evt.data.payment.status, evt.data.payment.amount, evt.data.payment.amount_minor, evt.data.payment.currency],
    ['10452', 'paid', 249.5, 24950, 'SAR']
  );
  assert.deepStrictEqual([evt.data.payment.provider, evt.data.payment.provider_invoice_id, evt.data.payment.live, evt.data.payment.sent_by], ['moyasar', 'inv-wh-1', true, 'Ahmed']);
  assert.strictEqual(evt.data.payment.paid_at, '2026-11-30T09:42:10.000Z');
  assert.strictEqual(evt.data.thread_id, String(thread._id));
  assert.deepStrictEqual(evt.data.channel, { id: 'ch1', type: 'whatsapp', name: 'Sales' });
  assert.strictEqual(evt.data.contact.phone, '966500000040');
  // An endpoint for messages only is not told
  assert.strictEqual(await lastEvent(onlyMessages.id, 'payment.paid'), undefined);

  await events.paymentChanged(T, { ...link, status: 'expired', paidAt: null });
  assert.strictEqual((await lastEvent(all.id, 'payment.expired')).data.payment.status, 'expired');
  // Statuses that are not an event (still pending, a failed attempt) send nothing
  assert.strictEqual(await events.paymentChanged(T, { ...link, status: 'failed' }), null);
  assert.strictEqual(await events.paymentChanged(T, { ...link, status: 'pending' }), null);
});

// ── Delivery ──

test('delivery: signed POST with the event and delivery headers; 2xx = delivered and logged', { skip }, async () => {
  queued = [];
  received.length = 0;
  reply = { status: 204, body: '', delayMs: 0 };
  await meta('966500000040', 'deliver me');
  const jobs = [...queued];
  assert.strictEqual(jobs.length, 2, 'one delivery per endpoint that takes it');
  assert.ok(jobs.every(j => j.opts.jobId === j.data.deliveryId && /^dlv_[0-9a-f]{24}$/.test(j.data.deliveryId)));
  await runQueued();

  const hit = received.find(r => r.path === '/all');
  assert.ok(hit, 'the endpoint was called');
  assert.strictEqual(hit.headers['content-type'], 'application/json');
  assert.strictEqual(hit.headers['x-wakeel-event'], 'message.received');
  assert.match(hit.headers['user-agent'], /^Wakeel-Webhooks\//);
  assert.ok(signature.verifySignature(hit.headers['x-wakeel-signature'], hit.body, all.secret), 'signed with the endpoint\'s secret');
  assert.ok(!signature.verifySignature(hit.headers['x-wakeel-signature'], hit.body, onlyMessages.secret), 'not with another endpoint\'s');
  const body = JSON.parse(hit.body);
  assert.strictEqual(body.data.message.text, 'deliver me');

  const logged = await WebhookDelivery.findById(hit.headers['x-wakeel-delivery']).lean();
  assert.strictEqual(logged.status, 'SUCCEEDED');
  assert.strictEqual(logged.attempts, 1);
  assert.strictEqual(logged.lastStatusCode, 204);
  assert.strictEqual(logged.eventId, body.id);
  const health = await WebhookEndpoint.findById(all.id).lean();
  assert.ok(health.lastSuccessAt && health.failureCount === 0);
});

test('delivery: failures are retried with the same delivery id, then given up; timeouts count as failures', { skip }, async () => {
  queued = [];
  received.length = 0;
  reply = { status: 500, body: 'boom', delayMs: 0 };
  await events.publish(T, 'conversation.closed', { thread_id: 'x' }); // only "all" takes it
  const [job] = queued;
  assert.strictEqual(queued.length, 1);

  let out = await runQueued();
  assert.match(out[0].thrown, /HTTP 500/, 'thrown so the queue retries');
  let logged = await WebhookDelivery.findById(job.data.deliveryId).lean();
  assert.strictEqual(logged.status, 'RETRYING');
  assert.ok(Math.abs(logged.nextAttemptAt - Date.now() - delivery.RETRY_DELAYS_MS[0]) < 5000, 'next attempt in a minute');
  assert.strictEqual(logged.lastResponse, 'boom');

  // Timeout on the next attempt
  delivery.settings.timeoutMs = 300;
  reply = { status: 200, body: 'late', delayMs: 1000 };
  queued = [job];
  out = await runQueued({ attemptsMade: 1 });
  assert.match(out[0].thrown, /No answer within/);
  delivery.settings.timeoutMs = 10000;

  // Last attempt fails: FAILED, not thrown (nothing more to schedule)
  reply = { status: 503, body: '', delayMs: 0 };
  queued = [job];
  out = await runQueued({ attemptsMade: delivery.MAX_ATTEMPTS - 1 });
  assert.ok(!out[0].thrown);
  logged = await WebhookDelivery.findById(job.data.deliveryId).lean();
  assert.deepStrictEqual([logged.status, logged.attempts, logged.lastStatusCode, logged.nextAttemptAt], ['FAILED', 3, 503, null]);
  assert.deepStrictEqual(logged.attemptLog.map(a => a.statusCode), [500, null, 503]);
  assert.strictEqual(new Set(received.filter(r => r.path === '/all').map(r => r.headers['x-wakeel-delivery'])).size, 1, 'same X-Wakeel-Delivery on every attempt');

  // Resent from the log once the receiver is fixed
  reply = { status: 200, body: 'ok', delayMs: 0 };
  const again = await endpoints.resendDelivery(T, all.id, job.data.deliveryId);
  assert.ok(again.ok && again.statusCode === 200);
  assert.strictEqual((await WebhookDelivery.findById(job.data.deliveryId).lean()).status, 'SUCCEEDED');

  // The retry schedule spans hours
  const total = delivery.RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
  assert.ok(total >= 12 * 3600e3, `${total / 3600e3} h`);
});

test('an endpoint failing for over 24 hours (20+ times) is disabled, the dashboard is told, and it can be turned back on', { skip }, async () => {
  const flaky = await endpoints.create(T, { url: `${base}/flaky`, events: ['conversation.reopened'] });
  const socketEvents = [];
  const socketService = require(fromRoot('src/services/socket.service'));
  const original = socketService.emitToTenant;
  socketService.emitToTenant = (tenantId, name, data) => socketEvents.push({ tenantId, name, data });
  try {
    await WebhookEndpoint.updateOne({ _id: flaky.id }, { $set: { failureCount: delivery.DISABLE_AFTER_FAILURES - 1, failingSince: new Date(Date.now() - 25 * 3600e3) } });
    reply = { status: 502, body: '', delayMs: 0 };
    queued = [];
    await events.publish(T, 'conversation.reopened', { thread_id: 'y' });
    const flakyJobs = [];
    for (const j of queued) if ((await WebhookDelivery.findById(j.data.deliveryId).lean()).endpointId === flaky.id) flakyJobs.push(j);
    queued = flakyJobs;
    await runQueued();

    const disabled = await endpoints.get(T, flaky.id);
    assert.strictEqual(disabled.enabled, false);
    assert.match(disabled.disabledReason, /Disabled automatically: 20 failed attempts/);
    assert.deepStrictEqual(socketEvents.filter(e => e.name === 'webhook_endpoint_disabled').map(e => [e.tenantId, e.data.id]), [[T, flaky.id]]);

    // No new events while disabled; a delivery still queued ends as FAILED
    queued = [];
    await events.publish(T, 'conversation.reopened', { thread_id: 'z' });
    for (const j of queued) assert.notStrictEqual((await WebhookDelivery.findById(j.data.deliveryId).lean()).endpointId, flaky.id);
    queued = flakyJobs;
    await WebhookDelivery.updateOne({ _id: flakyJobs[0].data.deliveryId }, { $set: { status: 'RETRYING' } });
    await runQueued({ attemptsMade: 1 });
    assert.strictEqual((await WebhookDelivery.findById(flakyJobs[0].data.deliveryId).lean()).lastError, 'The endpoint is disabled');
    await assert.rejects(endpoints.resendDelivery(T, flaky.id, flakyJobs[0].data.deliveryId), (e) => e.code === 'ENDPOINT_DISABLED');

    // The test button still reaches it; turning it on clears the failures
    reply = { status: 200, body: 'pong', delayMs: 0 };
    const t = await endpoints.sendTest(T, flaky.id);
    assert.deepStrictEqual([t.ok, t.statusCode, t.response], [true, 200, 'pong']);
    const testHit = received.filter(r => r.path === '/flaky').pop();
    assert.strictEqual(JSON.parse(testHit.body).type, 'webhook.test');
    const on = await endpoints.update(T, flaky.id, { enabled: true });
    assert.deepStrictEqual([on.enabled, on.failureCount, on.disabledReason], [true, 0, null]);
  } finally {
    socketService.emitToTenant = original;
    await endpoints.remove(T, flaky.id);
  }
});

test('a few failures (or a short outage) do not disable an endpoint', { skip }, async () => {
  await WebhookEndpoint.updateOne({ _id: all.id }, { $set: { failureCount: 50, failingSince: new Date(Date.now() - 2 * 3600e3) } });
  reply = { status: 500, body: '', delayMs: 0 };
  queued = [];
  await events.publish(T, 'conversation.unassigned', { thread_id: 'q' });
  await runQueued();
  assert.strictEqual((await endpoints.get(T, all.id)).enabled, true);
  reply = { status: 200, body: '', delayMs: 0 };
  await events.publish(T, 'conversation.unassigned', { thread_id: 'q2' });
  await runQueued();
  const healthy = await endpoints.get(T, all.id);
  assert.deepStrictEqual([healthy.failureCount, healthy.failingSince], [0, null], 'a success clears the run');
});

test('rotating the secret: the new one is shown once, both sign for 24 hours', { skip }, async () => {
  const rotated = await endpoints.rotateSecret(T, onlyMessages.id);
  assert.notStrictEqual(rotated.secret, onlyMessages.secret);
  assert.ok(Date.parse(rotated.previousSecretExpiresAt) > Date.now() + 23 * 3600e3);
  received.length = 0;
  reply = { status: 200, body: '', delayMs: 0 };
  await endpoints.sendTest(T, onlyMessages.id);
  const hit = received.find(r => r.path === '/messages');
  assert.ok(signature.verifySignature(hit.headers['x-wakeel-signature'], hit.body, rotated.secret), 'new secret');
  assert.ok(signature.verifySignature(hit.headers['x-wakeel-signature'], hit.body, onlyMessages.secret), 'old secret, during the overlap');
  onlyMessages.secret = rotated.secret;
});

test('the delivery log lists newest first, filters by status, and pages', { skip }, async () => {
  const page = await endpoints.deliveries(T, all.id, { limit: 2 });
  assert.strictEqual(page.data.length, 2);
  assert.ok(page.meta.total > 2 && page.meta.pages > 1);
  assert.ok(Date.parse(page.data[0].createdAt) >= Date.parse(page.data[1].createdAt));
  assert.ok(page.data[0].payload && page.data[0].eventType);
  const ok = await endpoints.deliveries(T, all.id, { status: 'SUCCEEDED', limit: 100 });
  assert.ok(ok.data.length && ok.data.every(d => d.status === 'SUCCEEDED'));
  await assert.rejects(endpoints.deliveries(T, stranger.id), (e) => e.status === 404);
});

test('a queue that cannot be reached keeps the deliveries as FAILED (resendable), and the caller never fails', { skip }, async () => {
  delivery.setQueue({ addBulk: async () => { throw new Error('Redis is down'); } });
  try {
    const result = await meta('966500000050', 'still saved');
    assert.ok(result.threadId, 'the message itself is handled');
    const last = await WebhookDelivery.findOne({ endpointId: all.id, eventType: 'message.received' }).sort({ createdAt: -1 }).lean();
    assert.strictEqual(last.payload.data.message.text, 'still saved');
    assert.strictEqual(last.status, 'FAILED');
    assert.match(last.lastError, /Redis is down/);
  } finally {
    delivery.setQueue({ addBulk: async (jobs) => { queued.push(...jobs); } });
  }
});

test('the older CRM webhook module keeps its functions (it is not replaced)', () => {
  const crm = require('fs').readFileSync(fromRoot('src/modules/webhook/webhook.service.js'), 'utf8');
  for (const fn of ['dispatchIncomingMessage', 'dispatchDeliveryStatus', 'dispatchClientSync', 'syncCrmContact', 'syncCrmTicket', 'sendTicketRated']) {
    assert.match(crm, new RegExp(`async ${fn}\\(`), fn);
  }
  const worker = require('fs').readFileSync(fromRoot('src/workers/meta.webhook.worker.js'), 'utf8');
  assert.match(worker, /webhookService\.dispatchIncomingMessage\(tenantId, \{\s*object: 'whatsapp_business_account'/, 'Meta messages still go to the CRM URL in Meta\'s format');
});

test('the real queue (Redis): a failed attempt is scheduled again after the first retry delay', { skip: skip || skipUnless('TEST_REDIS_HOST'), timeout: 30000 }, async () => {
  delivery.setQueue(null); // the real BullMQ queue, in the tests' Redis database
  const worker = delivery.start();
  const { Queue } = require(fromRoot('node_modules/bullmq'));
  const { bullConnection } = require(fromRoot('src/config/redis'));
  const q = new Queue(delivery.QUEUE_NAME, { connection: bullConnection });
  try {
    reply = { status: 500, body: '', delayMs: 0 };
    const evt = await events.publish(T, 'conversation.closed', { thread_id: 'real-queue' });
    const d = await WebhookDelivery.findOne({ eventId: evt.id }).lean();
    let state = null;
    for (let i = 0; i < 100 && state !== 'delayed'; i++) {
      await new Promise(r => setTimeout(r, 100));
      state = await (await q.getJob(d._id))?.getState();
    }
    assert.strictEqual(state, 'delayed', 'waiting for its retry');
    const score = Number(await (await q.client).zscore(`bull:${delivery.QUEUE_NAME}:delayed`, d._id));
    const runAt = Math.floor(score / 0x1000);
    assert.ok(Math.abs(runAt - Date.now() - delivery.RETRY_DELAYS_MS[0]) < 5000, `retry in ${(runAt - Date.now()) / 1000} s`);
    assert.strictEqual((await WebhookDelivery.findById(d._id).lean()).status, 'RETRYING');
  } finally {
    await delivery.stop();
    await q.obliterate({ force: true }).catch(() => {});
    await q.close();
    delivery.setQueue({ addBulk: async (jobs) => { queued.push(...jobs); } });
    assert.ok(worker);
  }
});

test('the API: a partner registers itself with the account\'s API key, reads its log, and removes itself', { skip }, async () => {
  const express = require(fromRoot('node_modules/express'));
  const app = express();
  app.use(express.json());
  app.use('/api/v1/webhooks', require(fromRoot('src/modules/webhooks/webhooks.routes')));
  const api = app.listen(0);
  await new Promise(resolve => api.once('listening', resolve));
  const root = `http://127.0.0.1:${api.address().port}/api/v1/webhooks`;
  const call = async (method, path = '', body, token = API_TOKEN) => {
    const res = await fetch(root + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  try {
    assert.strictEqual((await call('GET', '', undefined, null)).status, 401);

    const created = await call('POST', '', { url: `${base}/partner`, events: ['message.received', 'conversation.assigned'], description: 'Rushd agent' });
    assert.strictEqual(created.status, 201);
    assert.strictEqual(created.body.success, true);
    assert.match(created.body.data.secret, /^wsec_/);
    assert.strictEqual(created.body.data.createdVia, 'API');
    const id = created.body.data.id;

    const listed = await call('GET');
    assert.deepStrictEqual(listed.body.data.map(e => e.id), [id], 'only this account\'s endpoints');
    assert.ok(!('secret' in listed.body.data[0]));

    const again = await call('POST', '', { url: `${base}/partner` });
    assert.strictEqual(again.status, 409);
    assert.deepStrictEqual([again.body.error.code, again.body.data.id], ['ENDPOINT_EXISTS', id]);

    process.env.WEBHOOKS_ALLOW_PRIVATE = 'false';
    const unsafe = await call('POST', '', { url: 'http://127.0.0.1:6379' });
    process.env.WEBHOOKS_ALLOW_PRIVATE = 'true';
    assert.deepStrictEqual([unsafe.status, unsafe.body.error.code], [400, 'INVALID_WEBHOOK_URL']);

    reply = { status: 200, body: 'pong', delayMs: 0 };
    const t = await call('POST', `/${id}/test`);
    assert.deepStrictEqual([t.status, t.body.data.ok, t.body.data.statusCode], [200, true, 200]);
    const log = await call('GET', `/${id}/deliveries?status=SUCCEEDED`);
    assert.strictEqual(log.body.data[0].eventType, 'webhook.test');
    assert.strictEqual(log.body.meta.total, 1);

    const off = await call('PATCH', `/${id}`, { enabled: false });
    assert.strictEqual(off.body.data.enabled, false);
    assert.strictEqual((await call('GET', `/${'0'.repeat(24)}`)).status, 404);
    assert.strictEqual((await call('DELETE', `/${id}`)).body.data.deleted, true);
    assert.deepStrictEqual((await call('GET')).body.data, []);
  } finally {
    api.close();
  }
});
