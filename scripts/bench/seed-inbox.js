#!/usr/bin/env node
// Fills a conversations database with many conversations and messages for one account, to measure the
// inbox at scale (inbox-explain.js, or the dashboard pointed at this database), or to have realistic data
// to look at and build reports from. Shaped like the real data: a customer is their phone number, with one
// conversation per business number they write to, and in it one request (ticket) after another over the
// weeks — a few customers come back far more often than the rest. Requests read like real support chats
// (Arabic questions about orders, prices, delivery…, agents' and the bot's replies, photos, voice notes,
// read ticks, reply delays). Size: THREADS conversations × REQUESTS requests on average × MESSAGES messages.
// The same SEED gives the same data. Writes the raw collections, so it creates none of the models' indexes:
// that is what inbox-explain.js --create-indexes is for, to see before and after. See README.md.
const { MongoClient, ObjectId } = require('mongodb');

const env = (name, fallback) => (process.env[name] === undefined || process.env[name] === '' ? fallback : process.env[name]);
const MONGO_URI = env('MONGO_URI');
const TENANT_ID = env('TENANT_ID', 'bench');
const CHANNEL_ID = env('CHANNEL_ID', 'bench-1');
const CHANNELS = env('CHANNELS', CHANNEL_ID).split(',').map(s => s.trim()).filter(Boolean); // numbers to spread over
const THREADS = Number(env('THREADS', 100000));
const REQUESTS = Number(env('REQUESTS', 1)); // requests (tickets) per conversation on average
const MESSAGES = Number(env('MESSAGES', 5)); // messages per request
// Share of customers who also write to a second number of the account (only with several CHANNELS)
const SHARED = CHANNELS.length > 1 ? Number(env('SHARED', 0.15)) : 0;
const DAYS = Number(env('DAYS', 90));
const SEED = Number(env('SEED', 1));
const BATCH = 5000;

if (!MONGO_URI || !/\/[^/?]+(\?|$)/.test(MONGO_URI.replace(/^mongodb(\+srv)?:\/\/[^/]+/, ''))) {
  console.error('Set MONGO_URI with a database name, e.g. mongodb://127.0.0.1:27017/wakeel_bench (a throwaway database).');
  process.exit(1);
}

const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;

// Same SEED → same data (mulberry32)
let state = SEED >>> 0;
const random = () => {
  state = (state + 0x6D2B79F5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (list) => list[Math.floor(random() * list.length)];
const between = (min, max) => min + Math.floor(random() * (max - min + 1));
/** One of `weights`' keys, by weight */
const weighted = (weights) => {
  let r = random() * Object.values(weights).reduce((a, b) => a + b, 0);
  for (const [key, w] of Object.entries(weights)) if ((r -= w) < 0) return key;
  return Object.keys(weights)[0];
};

const FIRST = ['أحمد', 'محمد', 'عبدالله', 'خالد', 'فهد', 'سعود', 'عمر', 'يوسف', 'فيصل', 'تركي', 'سارة', 'نورة', 'ريم', 'لمى', 'هند', 'منيرة', 'جود', 'دانة', 'شهد', 'أمل'];
const LAST = ['العتيبي', 'القحطاني', 'الشمري', 'الدوسري', 'الحربي', 'المطيري', 'الزهراني', 'الغامدي', 'السبيعي', 'العنزي', 'الشهري', 'المالكي'];
const AGENTS = ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5'];

// Customer opening, agent answer, customer follow-up, agent answer, customer closing — per topic
const TOPICS = [
  ['متى يوصل طلبي؟ رقم الطلب #{o}', 'أهلاً {f}، طلبك #{o} طلع مع شركة الشحن ويوصلك خلال يومين', 'طيب ممكن رقم التتبع؟', 'أكيد، رقم التتبع SA{o}KSA وتقدر تتابعه من موقع الشحن', 'شكراً لكم'],
  ['كم سعر الباقة الشهرية؟', 'هلا {f}، الباقة الأساسية 99 ريال شهرياً والمتقدمة 199 ريال', 'وش الفرق بينهم؟', 'المتقدمة فيها حملات وتقارير ورقمين واتساب بدل رقم واحد', 'تمام بفكر وأرجع لكم'],
  ['استلمت المنتج ناقص قطعة', 'نعتذر منك {f}، ممكن ترسل صورة للمنتج ورقم الطلب؟', 'رقم الطلب #{o}', 'تم تسجيل البلاغ وبنرسل القطعة الناقصة بدون رسوم خلال 3 أيام', 'ممتاز شكراً'],
  ['أبغى أرجع الطلب #{o}', 'أهلاً {f}، الإرجاع متاح خلال 14 يوم، هل المنتج بحالته الأصلية؟', 'إيه ما فتحته', 'تم إنشاء طلب الإرجاع، المندوب يتواصل معك بكرة', 'تمام بانتظاره'],
  ['عندكم توصيل للرياض؟', 'إيه {f}، التوصيل للرياض خلال 24 ساعة', 'والتوصيل مجاني؟', 'مجاني للطلبات فوق 200 ريال', 'حلو بطلب الحين'],
  ['ما قدرت أدفع بالبطاقة', 'نعتذر {f}، وش رسالة الخطأ اللي تطلع لك؟', 'يقول العملية مرفوضة', 'جرب مرة ثانية أو استخدم مدى أو Apple Pay، وإذا تكررت كلمنا', 'زبطت مع مدى شكراً'],
  ['أبغى أحجز موعد يوم الخميس', 'أهلاً {f}، عندنا موعد الساعة 4 العصر أو 7 المساء', 'الساعة 7 لو سمحت', 'تم الحجز يوم الخميس الساعة 7، بنرسل لك تذكير قبلها', 'شكراً جزيلاً'],
  ['التطبيق ما يفتح عندي', 'نعتذر {f}، هل جربت تحدث التطبيق لآخر إصدار؟', 'حدثته ونفس المشكلة', 'تم تحويلك للدعم الفني وبيتواصلون معك خلال ساعة', 'طيب بانتظاركم'],
  ['هل يوجد خصم على الطلبات الكبيرة؟', 'هلا {f}، نعم عندنا خصم 10% للطلبات فوق 50 قطعة', 'أبغى 80 قطعة', 'تم إرسال عرض السعر لك، صالح لمدة أسبوع', 'وصلني شكراً'],
  ['أبغى أغير عنوان التوصيل للطلب #{o}', 'أكيد {f}، أرسل العنوان الجديد', 'حي النرجس، شارع الأمير سلطان', 'تم تحديث العنوان، وموعد التوصيل ما تغير', 'تمام مشكورين']
];
const BOT_FIRST = 'أهلاً بك في خدمة العملاء 👋 تم استلام رسالتك وبيرد عليك أحد موظفينا قريباً';
// More customers write around noon and in the evening
const HOURS = { 0: 2, 1: 1, 2: 1, 7: 1, 8: 3, 9: 5, 10: 7, 11: 8, 12: 8, 13: 7, 14: 5, 15: 5, 16: 6, 17: 6, 18: 7, 19: 8, 20: 9, 21: 9, 22: 7, 23: 4 };

/** Requests per conversation for `count` conversations, REQUESTS on average (exactly, in total): many customers
 *  write once or twice, a few far more often (log-normal), none more than 5 × REQUESTS */
function requestCounts(count) {
  const total = Math.round(count * REQUESTS);
  if (total <= count) return Array(count).fill(1);
  const cap = Math.max(2, Math.round(REQUESTS * 5));
  const sigma = 1.1;
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const counts = Array.from({ length: count }, () =>
    Math.min(cap, 1 + Math.floor((REQUESTS - 0.5) * Math.exp(sigma * normal() - (sigma * sigma) / 2))));
  // Exactly `total`: one more or one less for random customers
  let diff = total - counts.reduce((a, b) => a + b, 0);
  while (diff !== 0) {
    const i = Math.floor(random() * count);
    if (diff > 0 && counts[i] < cap) { counts[i]++; diff--; } else if (diff < 0 && counts[i] > 1) { counts[i]--; diff++; }
  }
  return counts;
}

const newCustomer = (no) => {
  const first = pick(FIRST);
  return { phone: `9665${String(no).padStart(8, '0')}`, first, name: `${first} ${pick(LAST)}`, agent: pick(AGENTS) };
};

/** One request (ticket): MESSAGES messages from `startAt`, alternating customer / team */
function request(n, k, threadId, customer, startAt) {
  const topic = pick(TOPICS);
  const order = String(between(10000, 99999));
  const fill = (text) => text.replace('{f}', customer.first).replace(/\{o\}/g, order);
  // The agent answers after 1 min … 4 h (the bot at once), the customer after 1–30 min
  const botFirst = random() < 0.3;
  // A returning customer usually gets the agent who helped them before
  const agent = random() < 0.6 ? customer.agent : pick(AGENTS);
  const ticketId = `bench-${n}-${k}`;
  let at = startAt;
  const messages = [];
  for (let m = 0; m < MESSAGES; m++) {
    const inbound = m % 2 === 0;
    if (m > 0) at += (inbound ? between(1, 30) : (m === 1 && botFirst ? between(0, 1) : Math.round(Math.exp(random() * 5.5)))) * MINUTE;
    const bot = !inbound && m === 1 && botFirst;
    const step = bot ? null : (inbound ? [0, 2, 4] : [1, 3])[Math.floor(m / 2) % (inbound ? 3 : 2)];
    const msg = {
      threadId, direction: inbound ? 'INBOUND' : 'OUTBOUND', type: 'TEXT',
      content: bot ? BOT_FIRST : fill(topic[step]), hasMedia: false,
      status: inbound ? 'DELIVERED' : weighted({ READ: 70, DELIVERED: 18, SENT: 8, FAILED: 4 }),
      metaMessageId: `wamid.bench.${n}.${k}.${m}`, ticketId, isInternal: false,
      senderId: inbound || bot ? null : agent, isAutomated: bot, source: bot ? 'FLOW' : null,
      campaignName: null, mentions: [], createdAt: new Date(at), updatedAt: new Date(at), __v: 0
    };
    // Some customers send a photo or a voice note in the middle of a chat; agents sometimes send a PDF
    const media = random();
    if (inbound && m > 0 && media < 0.08) Object.assign(msg, { type: 'IMAGE', content: 'صورة', hasMedia: true, mediaUrl: `/uploads/bench/${n}-${k}-${m}.jpg`, mediaMime: 'image/jpeg' });
    else if (inbound && m > 0 && media > 0.96) Object.assign(msg, { type: 'AUDIO', content: '', hasMedia: true, mediaUrl: `/uploads/bench/${n}-${k}-${m}.ogg`, mediaMime: 'audio/ogg' });
    else if (!inbound && !bot && media < 0.04) Object.assign(msg, { type: 'DOCUMENT', content: 'عرض السعر.pdf', hasMedia: true, mediaUrl: `/uploads/bench/${n}-${k}-${m}.pdf`, mediaMime: 'application/pdf' });
    messages.push(msg);
  }
  return messages;
}

/** One conversation (a customer on one number) with `requests` requests over the last DAYS days */
function conversation(n, channelId, customer, requests, now) {
  const _id = new ObjectId();
  // When each request starts: spread over the period, at the hours customers write most, never overlapping
  const starts = Array.from({ length: requests }, () => {
    const d = new Date(now - random() * DAYS * DAY);
    d.setHours(Number(weighted(HOURS)), between(0, 59), between(0, 59), 0);
    return d.getTime();
  }).sort((a, b) => a - b);
  const messages = [];
  for (let k = 0; k < requests; k++) {
    const previousEnd = messages.length ? messages[messages.length - 1].createdAt.getTime() : 0;
    messages.push(...request(n, k, _id, customer, Math.max(starts[k], previousEnd + between(60, 600) * MINUTE)));
  }
  // Nothing in the future
  const late = messages[messages.length - 1].createdAt.getTime() - (now - MINUTE);
  if (late > 0) messages.forEach(m => { m.createdAt = new Date(m.createdAt.getTime() - late); m.updatedAt = m.createdAt; });

  const last = messages[messages.length - 1];
  const lastInbound = [...messages].reverse().find(m => m.direction === 'INBOUND');
  const waiting = last.direction === 'INBOUND' && now - last.createdAt.getTime() < 3 * DAY && random() < 0.5;
  const thread = {
    _id, tenantId: TENANT_ID, channelId, contactPhone: customer.phone,
    contactName: customer.name, nameEditedAt: null, lastMessageAt: last.createdAt, lastInboundAt: lastInbound?.createdAt || null,
    unreadCount: waiting ? between(1, 2) : 0, flowState: null, aiSummary: null, aiSuggestion: null, tagIds: [], stageId: null,
    stageHistory: [], createdAt: messages[0].createdAt, updatedAt: last.createdAt, __v: 0
  };
  return { thread, messages };
}

(async () => {
  const client = await MongoClient.connect(MONGO_URI);
  const db = client.db();
  const threads = db.collection('chat_threads');
  const messages = db.collection('chat_messages');
  // Conversations of any other account mean a real database (development or production): never write there
  const other = await threads.findOne({ tenantId: { $ne: TENANT_ID } }, { projection: { tenantId: 1 } });
  if (other) {
    console.error(`Database ${db.databaseName} has conversations of other accounts (e.g. ${other.tenantId}): it looks like a real database. Use a throwaway one, e.g. mongodb://127.0.0.1:27017/wakeel_bench.`);
    await client.close();
    process.exit(1);
  }
  const existing = await threads.countDocuments({ tenantId: TENANT_ID });
  console.log(`Database ${db.databaseName}: ${existing} conversations of account ${TENANT_ID} already there; adding ${THREADS} conversations × ${REQUESTS} requests × ${MESSAGES} messages on ${CHANNELS.join(', ')}`);

  const startedAt = Date.now();
  const now = Date.now();
  let customerNo = existing; // phone numbers go on after those of earlier runs
  let previous = null; // the customer of the conversation before, and whether it was already a second one
  for (let done = 0; done < THREADS; done += BATCH) {
    const count = Math.min(BATCH, THREADS - done);
    const counts = requestCounts(count);
    const threadDocs = [];
    const messageDocs = [];
    for (let i = 0; i < count; i++) {
      const n = existing + done + i;
      // The next conversation is on another number (n % CHANNELS), so a customer can have it as their second
      const second = previous && !previous.second && random() < SHARED;
      const customer = second ? previous.customer : newCustomer(customerNo++);
      previous = { customer, second };
      const { thread, messages: msgs } = conversation(n, CHANNELS[n % CHANNELS.length], customer, counts[i], now);
      threadDocs.push(thread);
      messageDocs.push(...msgs);
    }
    await threads.insertMany(threadDocs, { ordered: false });
    if (messageDocs.length) await messages.insertMany(messageDocs, { ordered: false });
    console.log(`  ${done + count} / ${THREADS} conversations (${((Date.now() - startedAt) / 1000).toFixed(0)} s)`);
  }
  // Counted by aggregation, not distinct(): a large run's list of ids would pass MongoDB's 16 MB limit
  const distinct = async (collection, match, field) =>
    (await collection.aggregate([{ $match: match }, { $group: { _id: `$${field}` } }, { $count: 'n' }]).toArray())[0]?.n || 0;
  const customers = await distinct(threads, { tenantId: TENANT_ID }, 'contactPhone');
  const requests = await distinct(messages, { ticketId: /^bench-/ }, 'ticketId');
  console.log(`Done: ${customers} customers, ${await threads.countDocuments({ tenantId: TENANT_ID })} conversations, ${requests} requests, ${await messages.estimatedDocumentCount()} messages in the database`);
  await client.close();
})().catch(err => {
  console.error(err.message);
  process.exit(1);
});
