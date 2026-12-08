// Instagram and Messenger: Meta's webhook events become Live Chat messages (with the person's name the first
// time), our replies go out through the Send API (buttons as quick replies), and connecting a page creates
// its channels once per page, never on two accounts. Meta, the databases and Live Chat are test doubles.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { inject, fromRoot } = require('./helpers/env');

const posts = [];
let sendRefusal = null;
const gets = [];
inject('axios', {
  post: async (url, body, opts) => {
    posts.push({ url, body, params: opts?.params });
    // Meta's refusal of a message, when a test sets one
    if (url.endsWith('/me/messages') && sendRefusal) throw Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data: { error: sendRefusal } } });
    return { data: { message_id: 'm.out.1', success: true } };
  },
  get: async (url, opts) => {
    gets.push({ url, params: opts?.params });
    if (url.endsWith('/debug_token')) {
      return { data: { data: { is_valid: opts.params.input_token !== 'expired', app_id: opts.params.input_token === 'other-app-token' ? '999' : 'APP1' } } };
    }
    if (url.endsWith('/oauth/access_token')) {
      // A code from the JavaScript SDK is accepted only with an empty redirect_uri
      if (opts.params.code === 'sdk-code' && opts.params.redirect_uri !== '') {
        throw Object.assign(new Error('400'), { response: { data: { error: { message: 'Error validating verification code. Please make sure your redirect_uri is identical to the one you used in the OAuth dialog request' } } } });
      }
      return { data: { access_token: opts.params.fb_exchange_token ? 'long-user-token' : 'user-token' } };
    }
    if (url.endsWith('/me/accounts')) {
      return { data: { data: [{ id: 'PAGE1', name: 'Wakeel', access_token: 'page-token', picture: { data: { url: 'p.png' } }, instagram_business_account: { id: 'IG1', username: 'wakeel.cc', profile_picture_url: 'ig.png' } }] } };
    }
    return { data: { first_name: 'Sara', last_name: 'Ali', profile_pic: 'sara.png', name: 'Sara Ali', username: 'sara' } };
  },
  delete: async () => ({ data: {} })
});

let channels = [];
const fakePrisma = {
  whatsAppChannel: {
    findUnique: async ({ where }) => channels.find(c => c.id === where.id) || null,
    findFirst: async ({ where }) => channels.find(c => (!where.providerType || c.providerType === where.providerType) && (!where.externalId || c.externalId === where.externalId)) || null,
    findMany: async ({ where }) => channels.filter(c => (!where.externalId || where.externalId.in.includes(c.externalId)) && (!where.tenantId || c.tenantId === where.tenantId)),
    create: async ({ data }) => { const c = { id: `c${channels.length + 1}`, createdAt: new Date(), paidUntil: null, billingState: null, ...data }; channels.push(c); return c; },
    update: async ({ where, data }) => Object.assign(channels.find(c => c.id === where.id), data),
    delete: async ({ where }) => { channels = channels.filter(c => c.id !== where.id); }
  },
  systemSetting: { findUnique: async () => ({ data: {} }) },
  tenant: { findUnique: async () => ({ deductBalance: true }) }
};
inject('@prisma/client', { PrismaClient: class { constructor() { return fakePrisma; } } });
const received = [];
inject(fromRoot('src/modules/chat/chat.service'), { receiveMessage: async (...args) => { received.push(args); return { flowHandled: false, threadId: 'th1' }; } });
inject(fromRoot('src/modules/chatbot/autoReply'), { replyIfMatched: async () => null });
let knownThread = null;
inject(fromRoot('src/models/mongo/ChatThread'), { findOne: () => ({ lean: async () => knownThread }) });
let retryAllowed = true;
const redisStore = new Map();
inject(fromRoot('src/config/redis'), {
  redisClient: {
    status: 'ready',
    get: async (key) => redisStore.get(key) ?? null,
    del: async (key) => { redisStore.delete(key); return 1; },
    set: async (key, value) => {
      if (key.startsWith('social:profile:')) return retryAllowed ? 'OK' : null;
      redisStore.set(key, value);
      return 'OK';
    }
  }
});

process.env.META_FB_APP_ID = 'APP1';
const inbound = require(fromRoot('src/modules/social/social.inbound'));
const sender = require(fromRoot('src/modules/social/social.sender'));
const socialService = require(fromRoot('src/modules/social/social.service'));

beforeEach(() => {
  posts.length = 0;
  gets.length = 0;
  received.length = 0;
  channels = [];
  knownThread = null;
  retryAllowed = true;
});

test('webhook events in the common message shape; our own echoes are skipped', () => {
  assert.deepStrictEqual(inbound.normalizeEvent({ sender: { id: '42' }, message: { mid: 'm1', text: 'السلام عليكم' } }).message,
    { id: 'm1', type: 'TEXT', content: 'السلام عليكم', interactiveId: null, hasMedia: false, mediaUrl: null, mediaMime: null });
  const tap = inbound.normalizeEvent({ sender: { id: '42' }, message: { mid: 'm2', text: 'الأسعار', quick_reply: { payload: 'F:q:1' } } }).message;
  assert.deepStrictEqual([tap.type, tap.interactiveId], ['INTERACTIVE', 'F:q:1']);
  const photo = inbound.normalizeEvent({ sender: { id: '42' }, message: { mid: 'm3', attachments: [{ type: 'image', payload: { url: 'https://cdn/x.jpg' } }] } }).message;
  assert.deepStrictEqual([photo.type, photo.hasMedia, photo.mediaUrl], ['IMAGE', true, 'https://cdn/x.jpg']);
  assert.match(inbound.normalizeEvent({ sender: { id: '42' }, message: { mid: 'm4', text: 'حلو', reply_to: { story: { url: 'https://story' } } } }).message.content, /رد على ستوري/);
  assert.strictEqual(inbound.normalizeEvent({ sender: { id: '42' }, postback: { title: 'ابدأ', payload: 'START' } }).message.interactiveId, 'START');
  assert.strictEqual(inbound.normalizeEvent({ sender: { id: 'PAGE1' }, message: { mid: 'm5', text: 'رد', is_echo: true } }).kind, 'skip');
});

test('an Instagram message reaches Live Chat as "ig:<id>" with the person\'s name the first time', async () => {
  channels = [{ id: 'ig', tenantId: 'T', providerType: 'INSTAGRAM', externalId: 'IG1', metaAccessToken: 'page-token' }];
  await inbound.processEntry('ig', { entry: { id: 'IG1', messaging: [{ sender: { id: '777' }, message: { mid: 'm1', text: 'مرحبا' } }] } });
  const [tenantId, channelId, contact, message] = received[0];
  assert.deepStrictEqual([tenantId, channelId, contact.address, contact.name, contact.phone], ['T', 'ig', 'ig:777', 'Sara Ali', null]);
  assert.deepStrictEqual(contact.info, { username: 'sara', avatarUrl: 'sara.png' });
  assert.strictEqual(message.content, 'مرحبا');
  assert.strictEqual(gets.at(-1).params.fields, 'name,username,profile_pic');

  knownThread = { contactName: 'Sara Ali' };
  gets.length = 0;
  await inbound.processEntry('ig', { entry: { id: 'IG1', messaging: [{ sender: { id: '777' }, message: { mid: 'm2', text: 'ثاني' } }] } });
  assert.strictEqual(gets.length, 0, 'a named conversation is not looked up again');
});

test('a conversation still without a name reads the profile again, at most every few hours', async () => {
  channels = [{ id: 'fb', tenantId: 'T', providerType: 'MESSENGER', externalId: 'PAGE1', metaAccessToken: 'page-token' }];
  knownThread = { contactName: 'fb:42' };
  await inbound.processEntry('fb', { entry: { id: 'PAGE1', messaging: [{ sender: { id: '42' }, message: { mid: 'm1', text: 'hi' } }] } });
  assert.strictEqual(gets.at(-1).params.fields, 'first_name,last_name,profile_pic');
  assert.strictEqual(received[0][2].name, 'Sara Ali');

  retryAllowed = false;
  gets.length = 0;
  await inbound.processEntry('fb', { entry: { id: 'PAGE1', messaging: [{ sender: { id: '42' }, message: { mid: 'm2', text: 'hi again' } }] } });
  assert.strictEqual(gets.length, 0, 'tried recently');
  assert.strictEqual(received[1][2].name, null);
});

test('replies: text, buttons as quick replies, a Messenger link button, Instagram link as text', async () => {
  const fb = { providerType: 'MESSENGER', metaAccessToken: 'page-token' };
  const ig = { providerType: 'INSTAGRAM', metaAccessToken: 'page-token' };
  const res = await sender.sendText(fb, 'fb:42', 'أهلاً');
  assert.deepStrictEqual(res, { messages: [{ id: 'm.out.1' }] });
  assert.match(posts[0].url, /\/me\/messages$/);
  assert.deepStrictEqual(posts[0].body, { recipient: { id: '42' }, messaging_type: 'RESPONSE', message: { text: 'أهلاً' } });
  assert.strictEqual(posts[0].params.access_token, 'page-token');

  await sender.sendButtons(ig, 'ig:9', 'اختر', [{ id: 'F:q:1', text: 'الأسعار والعروض الخاصة جداً' }]);
  assert.deepStrictEqual(posts[1].body.message.quick_replies, [{ content_type: 'text', title: 'الأسعار والعروض الخ…', payload: 'F:q:1' }]);

  await sender.sendLinkButton(fb, 'fb:42', 'متجرنا', 'افتح', 'https://x.co');
  assert.strictEqual(posts[2].body.message.attachment.payload.template_type, 'button');
  await sender.sendLinkButton(ig, 'ig:9', 'متجرنا', 'افتح', 'https://x.co');
  assert.strictEqual(posts[3].body.message.text, 'متجرنا\n\nافتح: https://x.co');
});

test('connecting a page: its Messenger and Instagram become channels, subscribed once, never on two accounts', async () => {
  const start = await socialService.startConnect('T', 'code-1');
  assert.deepStrictEqual(start.pages.map(p => [p.id, p.messenger, p.instagram.username, p.instagram.state]), [['PAGE1', 'FREE', 'wakeel.cc', 'FREE']]);
  assert.strictEqual(JSON.stringify(start).includes('page-token'), false, 'tokens never reach the browser');

  const done = await socialService.finishConnect('T', { sessionId: start.sessionId, pageId: 'PAGE1', messenger: true, instagram: true });
  assert.deepStrictEqual(done.map(c => [c.kind, c.name, c.externalId]), [['MESSENGER', 'Wakeel', 'PAGE1'], ['INSTAGRAM', '@wakeel.cc', 'IG1']]);
  assert.ok(channels.every(c => c.metaAccessToken === 'page-token' && c.status === 'CONNECTED'));
  assert.ok(posts.some(p => p.url.endsWith('/PAGE1/subscribed_apps') && p.params.subscribed_fields === 'messages,messaging_postbacks'));

  // The same page from another Wakeel account is refused
  const other = await socialService.startConnect('OTHER', 'code-2');
  assert.strictEqual(other.pages[0].messenger, 'ELSEWHERE');
  await assert.rejects(socialService.finishConnect('OTHER', { sessionId: other.sessionId, pageId: 'PAGE1', messenger: true }), (e) => e.status === 409);
  // Someone else's login session cannot be used
  await assert.rejects(socialService.finishConnect('OTHER', { sessionId: start.sessionId, pageId: 'PAGE1', messenger: true }), (e) => e.code === 'SESSION_EXPIRED');
});

test('the login popup\'s user token is used only when Meta says it was issued to our app', async () => {
  gets.length = 0;
  const start = await socialService.startConnect('T', { accessToken: 'popup-token' });
  assert.strictEqual(start.pages[0].id, 'PAGE1');
  assert.strictEqual(gets[0].params.access_token, 'APP1|' + process.env.META_APP_SECRET, 'checked with the app token');
  assert.strictEqual(gets.find(g => g.url.endsWith('/me/accounts')).params.access_token, 'long-user-token', 'pages come from the long-lived token');

  await assert.rejects(socialService.startConnect('T', { accessToken: 'other-app-token' }), (e) => e.status === 400);
  await assert.rejects(socialService.startConnect('T', { accessToken: 'expired' }), (e) => e.status === 400);
  await assert.rejects(socialService.startConnect('T', {}), (e) => e.status === 400);
});

test('a code from the JavaScript SDK is exchanged with an empty redirect_uri', async () => {
  const start = await socialService.startConnect('T', { code: 'sdk-code' });
  assert.strictEqual(start.pages[0].id, 'PAGE1');
});

test('a reply after 24h carries Meta\'s HUMAN_AGENT tag; normal replies are RESPONSE', async () => {
  const fb = { id: 'c1', providerType: 'MESSENGER', metaAccessToken: 'page-token' };
  posts.length = 0;
  await sender.sendText(fb, 'fb:9', 'hello');
  await sender.sendText(fb, 'fb:9', 'late reply', { humanAgent: true });
  await sender.sendButtons(fb, 'fb:9', 'pick', [{ id: 'a', text: 'A' }], { humanAgent: true });
  assert.deepStrictEqual(posts.map(p => [p.body.messaging_type, p.body.tag]), [['RESPONSE', undefined], ['MESSAGE_TAG', 'HUMAN_AGENT'], ['MESSAGE_TAG', 'HUMAN_AGENT']]);
});

test('Meta\'s refusal of a reply comes back with its reason and a code, not "status code 400"', async () => {
  const ig = { id: 'c1', providerType: 'INSTAGRAM', metaAccessToken: 'page-token' };
  const refused = async (error) => {
    sendRefusal = error;
    try {
      await sender.sendText(ig, 'ig:9', 'hello');
      return null;
    } catch (e) {
      return e;
    } finally {
      sendRefusal = null;
    }
  };
  const notApproved = await refused({ code: 10, message: '(#10) Application does not have permission for this action' });
  assert.deepStrictEqual([notApproved.status, notApproved.code, notApproved.message], [400, 'SOCIAL_NOT_APPROVED', '(#10) Application does not have permission for this action']);
  assert.strictEqual((await refused({ code: 10, error_subcode: 2534022, message: 'This message is sent outside of allowed window.' })).code, 'REPLY_WINDOW_CLOSED');
  assert.strictEqual((await refused({ code: 551, message: 'This person isn\'t available right now.' })).code, 'SOCIAL_USER_UNAVAILABLE');
  assert.strictEqual((await refused({ code: 190, message: 'Error validating access token' })).code, 'SOCIAL_RECONNECT');
  assert.strictEqual((await refused({ code: 100, message: 'Invalid parameter' })).code, 'SOCIAL_SEND_FAILED');
});

test('cards, shared posts and reels read as text (with the card\'s picture), not "[template]"', () => {
  const card = inbound.normalizeEvent({ sender: { id: '42' }, message: { mid: 'm9', attachments: [{ type: 'template', payload: { generic: { elements: [{
    title: 'استشارة مجانية', subtitle: 'للدراسة في تركيا', image_url: 'https://cdn/card.jpg',
    default_action: { url: 'https://example.com/a' }, buttons: [{ type: 'web_url', title: 'سجل الآن', url: 'https://example.com/r' }, { type: 'postback', title: 'تواصل معنا' }]
  }] } } }] } }).message;
  assert.deepStrictEqual([card.type, card.hasMedia, card.mediaUrl], ['IMAGE', true, 'https://cdn/card.jpg']);
  assert.strictEqual(card.content, '🗂️ بطاقة\n▪️ استشارة مجانية\nللدراسة في تركيا\n🔗 https://example.com/a\n🔘 سجل الآن: https://example.com/r\n🔘 تواصل معنا');
  assert.strictEqual(inbound.normalizeEvent({ sender: { id: '42' }, message: { mid: 'm10', attachments: [{ type: 'ig_reel', payload: { title: 'ريل جميل', url: 'https://ig/reel/1' } }] } }).message.content, '🎬 ريل\nريل جميل\nhttps://ig/reel/1');
  assert.strictEqual(inbound.normalizeEvent({ sender: { id: '42' }, message: { mid: 'm11', attachments: [{ type: 'share', payload: { url: 'https://ig/p/2' } }] } }).message.content, '🔗 منشور مشارك\nhttps://ig/p/2');
  assert.strictEqual(inbound.normalizeEvent({ sender: { id: '42' }, message: { mid: 'm12', attachments: [{ type: 'mystery', payload: {} }] } }).message.content, '[mystery]');
});

test('search inside a conversation: a short snippet around the match', () => {
  const { snippetOf } = require(fromRoot('src/modules/chat/chat.search'));
  assert.strictEqual(snippetOf('مرحبا كيف الحال', 'كيف'), 'مرحبا كيف الحال');
  const long = `${'a'.repeat(100)} السعر ${'b'.repeat(100)}`;
  const s = snippetOf(long, 'السعر');
  assert.ok(s.startsWith('…') && s.endsWith('…') && s.includes('السعر') && s.length < 110);
});
