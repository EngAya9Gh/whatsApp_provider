// API channel (modules/apichannel): made in the dashboard, used by the business's server. A customer message
// reaches Live Chat with who the customer is (checked strictly), retries with the same message_id are taken
// once, the conversation is read back without the team's notes, and the team's replies are not sent anywhere
// by Wakeel (the business gets them as the message.sent webhook). Databases and Live Chat are test doubles.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { inject, fromRoot } = require('./helpers/env');

let channels = [];
let tickets = 0;
inject('@prisma/client', {
  PrismaClient: class {
    constructor() {
      this.whatsAppChannel = {
        findMany: async ({ where }) => channels.filter(c => c.tenantId === where.tenantId && c.providerType === where.providerType),
        findFirst: async ({ where }) => channels.find(c => c.id === where.id && c.tenantId === where.tenantId && c.providerType === where.providerType) || null,
        create: async ({ data }) => {
          const c = { id: `c${channels.length + 1}`, createdAt: new Date('2026-12-07T09:00:00Z'), ...data };
          channels.push(c);
          return { ...c };
        },
        update: async ({ where, data }) => {
          const c = channels.find(x => x.id === where.id);
          Object.assign(c, data);
          return { ...c };
        },
        delete: async ({ where }) => { channels = channels.filter(c => c.id !== where.id); }
      };
      this.ticket = { count: async () => tickets };
    }
  }
});

const received = [];
const seen = new Set();
inject(fromRoot('src/modules/chat/chat.service'), {
  receiveMessage: async (...args) => {
    received.push(args);
    const id = args[3].id;
    if (seen.has(id)) return { flowHandled: false, duplicate: true, threadId: 'th1' };
    seen.add(id);
    return { flowHandled: false, threadId: 'th1' };
  }
});
const autoReplies = [];
inject(fromRoot('src/modules/chatbot/autoReply'), { replyIfMatched: async (...args) => { autoReplies.push(args); } });

let threads = [];
let rows = [];
let lastQuery = null;
let lastSort = null;
inject(fromRoot('src/models/mongo/ChatThread'), {
  findOne: (q) => ({ lean: async () => threads.find(t => t.tenantId === q.tenantId && t.channelId === q.channelId && t.contactPhone === q.contactPhone) || null })
});
inject(fromRoot('src/models/mongo/ChatMessage'), {
  find: (q) => {
    lastQuery = q;
    const chain = { sort(s) { lastSort = s; return chain; }, limit() { return chain; }, lean: async () => (lastSort?.createdAt === -1 ? [...rows].reverse() : rows) };
    return chain;
  }
});
// Replies on an API channel must never reach Meta
inject(fromRoot('src/modules/meta/meta.service'), new Proxy({}, { get: () => () => { throw new Error('Meta was called'); } }));

const service = require(fromRoot('src/modules/apichannel/apichannel.service'));
const channelSender = require(fromRoot('src/modules/channels/channel.sender'));
const { capabilitiesOf, LIVE_CHAT_PROVIDERS } = require(fromRoot('src/modules/channels/channel.kinds'));

let ch;
beforeEach(async () => {
  channels = [];
  tickets = 0;
  received.length = 0;
  seen.clear();
  autoReplies.length = 0;
  threads = [];
  rows = [];
  lastQuery = null;
  ch = await service.create('T', { name: ' تطبيق الجوال ' });
});

const user = { id: '12345', name: 'سارة أحمد', email: 'sara@example.com', phone: '0500000001', attributes: { company: 'الأفق', plan: 'Pro' } };

test('the dashboard: an API channel needs a name, can be switched off, and is deleted only without tickets', async () => {
  assert.deepStrictEqual(ch, { id: 'c1', name: 'تطبيق الجوال', enabled: true, createdAt: new Date('2026-12-07T09:00:00Z') });
  assert.strictEqual(channels[0].providerType, 'API');
  await assert.rejects(service.create('T', { name: '  ' }), e => e.status === 400);
  assert.deepStrictEqual((await service.list('T')).map(c => c.id), ['c1']);
  assert.deepStrictEqual(await service.list('OTHER'), []);

  assert.strictEqual((await service.update('T', ch.id, { enabled: false })).enabled, false);
  assert.strictEqual((await service.update('T', ch.id, { name: 'App' })).name, 'App');
  await assert.rejects(service.update('OTHER', ch.id, { name: 'x' }), e => e.status === 404, 'another account');

  tickets = 3;
  await assert.rejects(service.remove('T', ch.id), e => e.code === 'HAS_TICKETS');
  tickets = 0;
  assert.deepStrictEqual(await service.remove('T', ch.id), { deleted: true });
  assert.strictEqual(channels.length, 0);
});

test('a customer message reaches Live Chat with who the customer is, as an unverified phone', async () => {
  const res = await service.receive('T', ch.id, { user, text: ' فاتورتي خاطئة ', message_id: 'msg-1' });
  assert.deepStrictEqual(res, { thread_id: 'th1', external_id: `apiin.${ch.id}.msg-1`, duplicate: false, flow_handled: false });
  const [tenantId, channelId, contact, message] = received[0];
  assert.deepStrictEqual([tenantId, channelId], ['T', ch.id]);
  assert.deepStrictEqual(contact, {
    address: 'api:12345',
    name: 'سارة أحمد',
    phone: null,
    info: { userId: '12345', email: 'sara@example.com', phone: '966500000001', attributes: { company: 'الأفق', plan: 'Pro' }, verified: true }
  });
  assert.deepStrictEqual(
    [message.id, message.type, message.content, message.hasMedia, message.interactiveId],
    [`apiin.${ch.id}.msg-1`, 'TEXT', 'فاتورتي خاطئة', false, null]
  );
  assert.deepStrictEqual(autoReplies[0], ['T', { id: ch.id, providerType: 'API' }, 'th1', 'فاتورتي خاطئة'], 'keyword auto-replies answer as on other channels');

  // The same message_id again (a retry): taken once
  const again = await service.receive('T', ch.id, { user, text: 'فاتورتي خاطئة', message_id: 'msg-1' });
  assert.strictEqual(again.duplicate, true);
  assert.strictEqual(autoReplies.length, 1);

  // No message_id: each call is a new message; no name or email: "user <id>"
  await service.receive('T', ch.id, { user: { id: 7 }, text: 'hi' });
  assert.match(received[2][3].id, /^apiin\.[0-9a-f]{20}$/);
  assert.strictEqual(received[2][2].name, 'مستخدم 7');
  assert.strictEqual(received[2][2].address, 'api:7');
});

test('media and button answers', async () => {
  await service.receive('T', ch.id, { user, media: { url: 'https://files.example.com/i.png', type: 'image', mime_type: 'image/png' }, text: 'صورة الفاتورة' });
  const media = received[0][3];
  assert.deepStrictEqual([media.type, media.hasMedia, media.mediaUrl, media.mediaMime, media.content], ['IMAGE', true, 'https://files.example.com/i.png', 'image/png', 'صورة الفاتورة']);

  await service.receive('T', ch.id, { user, text: 'نعم', interactive_id: 'F:q:1' });
  assert.deepStrictEqual([received[1][3].type, received[1][3].interactiveId], ['INTERACTIVE', 'F:q:1']);
});

test('what the server sends is checked strictly, and each error names the field', async () => {
  const fails = async (body, match, status = 400) => {
    await assert.rejects(service.receive('T', ch.id, body), (e) => e.status === status && match.test(e.message), JSON.stringify(body));
  };
  await fails({ text: 'hi' }, /user must be an object/);
  await fails({ user: { name: 'x' }, text: 'hi' }, /user\.id is required/);
  await fails({ user: { id: '1', email: 'nope' }, text: 'hi' }, /user\.email/);
  await fails({ user: { id: '1', attributes: { 'a.b': 1 } }, text: 'hi' }, /user\.attributes key/);
  await fails({ user }, /Send text, media, or both/);
  await fails({ user, text: 'x'.repeat(4097) }, /at most 4096/);
  await fails({ user, media: { url: 'http://insecure.example.com/a.png', type: 'image' } }, /https/);
  await fails({ user, media: { url: 'https://x.example.com/a', type: 'sticker' } }, /media\.type/);
  await fails({ user, text: 'hi', message_id: 'has spaces' }, /message_id/);
  assert.strictEqual(received.length, 0, 'nothing reached Live Chat');

  await assert.rejects(service.receive('OTHER', ch.id, { user, text: 'hi' }), e => e.status === 404, 'another account\'s channel');
  await service.update('T', ch.id, { enabled: false });
  await assert.rejects(service.receive('T', ch.id, { user, text: 'hi' }), e => e.status === 409 && e.code === 'CHANNEL_OFF');
});

test('the conversation is read back without the team\'s notes: the latest messages, or the next ones after a time', async () => {
  await assert.rejects(service.messages('T', ch.id, {}), e => e.status === 400);
  assert.deepStrictEqual(await service.messages('T', ch.id, { user_id: '12345' }), { thread_id: null, messages: [] }, 'no conversation yet');

  threads = [{ _id: 'th1', tenantId: 'T', channelId: ch.id, contactPhone: 'api:12345' }];
  rows = [
    { _id: 'm1', direction: 'INBOUND', type: 'TEXT', content: 'فاتورتي خاطئة', status: 'DELIVERED', createdAt: new Date('2026-12-07T09:30:00Z') },
    { _id: 'm2', direction: 'OUTBOUND', type: 'INTERACTIVE', content: 'x', interactive: { body: 'هل تقصد فاتورة نوفمبر؟', options: [{ id: 'F:q:1', title: 'نعم' }] }, isAutomated: true, status: 'SENT', createdAt: new Date('2026-12-07T09:30:02Z') },
    { _id: 'm3', direction: 'OUTBOUND', type: 'IMAGE', content: 'الفاتورة المصححة', mediaUrl: 'https://cdn.example.com/f.png', mediaMime: 'image/png', senderId: 'A', status: 'READ', createdAt: new Date('2026-12-07T09:35:00Z') }
  ];
  const { thread_id: threadId, messages } = await service.messages('T', ch.id, { user_id: '12345' });
  assert.strictEqual(threadId, 'th1');
  assert.deepStrictEqual(lastQuery.isInternal, { $ne: true });
  assert.deepStrictEqual(lastQuery.type, { $ne: 'INTERNAL_NOTE' });
  assert.deepStrictEqual(messages.map(m => [m.id, m.direction, m.from, m.type, m.text]), [
    ['m1', 'inbound', 'customer', 'text', 'فاتورتي خاطئة'],
    ['m2', 'outbound', 'bot', 'interactive', 'هل تقصد فاتورة نوفمبر؟'],
    ['m3', 'outbound', 'agent', 'image', 'الفاتورة المصححة']
  ]);
  assert.deepStrictEqual(messages[1].options, [{ id: 'F:q:1', title: 'نعم' }]);
  assert.deepStrictEqual([messages[2].media_url, messages[2].mime_type, messages[2].status], ['https://cdn.example.com/f.png', 'image/png', 'read']);

  await service.messages('T', ch.id, { user_id: '12345', after: '2026-12-07T09:30:00Z' });
  assert.deepStrictEqual(lastQuery.createdAt, { $gt: new Date('2026-12-07T09:30:00Z') });
  await assert.rejects(service.messages('T', ch.id, { user_id: '12345', after: 'yesterday' }), e => e.status === 400);
});

test('the team\'s replies are kept for the business\'s server, never sent to a platform', async () => {
  assert.strictEqual(capabilitiesOf('API').liveChat, true);
  assert.strictEqual(capabilitiesOf('API').metered, false, 'no WhatsApp quota');
  assert.ok(LIVE_CHAT_PROVIDERS.includes('API'));
  const channel = { id: ch.id, providerType: 'API' };
  for (const sent of [
    await channelSender.sendText(channel, 'api:12345', 'أهلاً'),
    await channelSender.sendButtons(channel, 'api:12345', 'اختر', [{ id: '1', text: 'نعم' }]),
    await channelSender.sendMedia(channel, 'api:12345', 'image', 'https://x/y.png', ''),
    await channelSender.sendLinkButton(channel, 'api:12345', 'ادفع', 'الدفع', 'https://pay.example.com')
  ]) {
    assert.match(sent.messages[0].id, /^api\.[0-9a-f]{16}$/);
  }
});
