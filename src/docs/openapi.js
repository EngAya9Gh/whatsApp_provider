// The public API reference (OpenAPI 3.1), served as JSON at /api/openapi.json and as an interactive page at
// /api/docs (docs.routes.js). tests/openapi.test.js checks that every path here answers in the real app, so a
// route that is renamed or removed fails the build until this file follows.
//
// Scope: what a customer's own system (CRM, ERP, shop) calls with an API key from the API Keys page. The
// dashboard-only screens (billing, team, settings) are not listed.

const PHONE = {
  type: 'string',
  description: 'Recipient in international format without + or spaces (country code first). On QR numbers a WhatsApp group id (…@g.us) also works.',
  example: '966500000000'
};
const CHANNEL_ID = {
  type: 'string',
  description: 'Which of your numbers sends it (id from GET /api/v1/channels, or GET /api/whatsapp/numbers for QR numbers). Omit it to send from your default QR number (the oldest connected one). Meta Cloud numbers need it.',
  example: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e'
};
const OBJECT_ID = { type: 'string', example: '66a1f2c3d4e5f67890123456' };
const UUID = { type: 'string', format: 'uuid', example: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e' };
const DATE = { type: 'string', format: 'date-time', example: '2026-11-28T09:30:00.000Z' };

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const jsonBody = (schema, example) => ({ required: true, content: { 'application/json': { schema, ...(example !== undefined && { example }) } } });
const formBody = (schema) => ({ required: true, content: { 'multipart/form-data': { schema } } });
const jsonResponse = (description, schema, example) => ({ description, content: { 'application/json': { schema, ...(example !== undefined && { example }) } } });
const okResponse = (message) => jsonResponse('Done', ref('Ok'), { success: true, message });
const errorRef = (name) => ({ $ref: `#/components/responses/${name}` });
const dataOf = (schema, extra = {}) => ({ type: 'object', properties: { success: { type: 'boolean', const: true }, data: schema, ...extra } });
const page = (description = 'Page number') => ({ name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 }, description });
const limit = (def, max) => ({ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, default: def, ...(max && { maximum: max }) }, description: 'Items per page' });
const threadIdParam = { name: 'threadId', in: 'path', required: true, schema: OBJECT_ID, description: 'Conversation id (`id` of an item of GET /api/v1/chat/threads)' };
const idParam = (description) => ({ name: 'id', in: 'path', required: true, schema: UUID, description });
const webhookIdParam = { name: 'id', in: 'path', required: true, schema: OBJECT_ID, description: 'Endpoint id (`id` from GET /api/v1/webhooks)' };
const { EVENT_TYPES: WEBHOOK_EVENTS } = require('../modules/webhooks/webhook.events');

/** The usual failures of a request, in addition to the ones listed on the operation */
const COMMON_ERRORS = { 400: errorRef('BadRequest'), 401: errorRef('Unauthorized'), 403: errorRef('Forbidden') };
const SEND_ERRORS = { ...COMMON_ERRORS, 402: errorRef('QuotaExceeded'), 429: errorRef('RateLimited') };

const operation = (tag, summary, description, responses, rest = {}) => ({
  tags: [tag],
  summary,
  description,
  responses: { ...COMMON_ERRORS, ...responses },
  ...rest
});
const sendOperation = (summary, description, requestBody, responses = { 200: okResponse('Message sent successfully') }, rest = {}) => ({
  tags: ['Messages'],
  summary,
  description,
  requestBody,
  responses: { ...SEND_ERRORS, ...responses },
  ...rest
});

// ── Signed webhook events (src/modules/webhooks) ──
const SIGNED_HEADERS = [
  { name: 'X-Wakeel-Signature', in: 'header', required: true, schema: { type: 'string', example: 't=1764495000,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd' }, description: 'HMAC-SHA256 of "<t>.<raw body>" with the endpoint\'s secret (see Webhooks at the top of the page). Two v1 values for 24 hours after a secret rotation.' },
  { name: 'X-Wakeel-Event', in: 'header', required: true, schema: { type: 'string', example: 'message.received' } },
  { name: 'X-Wakeel-Delivery', in: 'header', required: true, schema: { type: 'string', example: 'dlv_0a1b2c3d4e5f60718293a4b5' }, description: 'Same on every retry of this event to this endpoint: skip one you already handled' }
];
const envelopeExample = (type, data) => ({ id: 'evt_5f1c2e9a7b3d4c6e8f0a1b2c', type, created_at: '2026-11-30T09:30:00.000Z', account_id: '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f', data });
const signedEvent = (type, summary, description, dataSchema, example) => ({
  post: {
    summary: `Signed · ${summary}`,
    description,
    parameters: SIGNED_HEADERS,
    requestBody: jsonBody({ allOf: [ref('WebhookEnvelope'), { type: 'object', properties: { type: { const: type }, ...(dataSchema && { data: ref(dataSchema) }) } }] }, envelopeExample(type, example)),
    responses: { 200: { description: 'Any 2xx within 10 seconds = delivered. Anything else is retried (1 min, 5 min, 30 min, 2 h, 5 h, 10 h).' } }
  }
});
const conversationExample = (extra = {}) => ({
  thread_id: '674a1f2c3d4e5f6789012345',
  ticket: { id: '9b2f4c6e-1a3d-4e5f-8a7b-6c5d4e3f2a1b', number: '#TK-0042', status: 'open', subject: 'محادثة واتساب' },
  channel: { id: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e', type: 'whatsapp', name: 'Support line' },
  contact: { address: '966500000000', phone: '966500000000', name: 'Sara' },
  assignee: { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', name: 'Ahmed' },
  team: { id: '674a1f2c3d4e5f67890123aa', name: 'Support' },
  ...extra
});

const paymentExample = (extra = {}) => ({
  payment: {
    id: '674a1f2c3d4e5f67890123bb',
    reference: '10452',
    status: 'paid',
    amount: 249,
    amount_minor: 24900,
    currency: 'SAR',
    description: 'Black abaya size 54 + delivery',
    provider: 'moyasar',
    provider_invoice_id: '3c4b5a69-7d8e-4f10-9a2b-3c4d5e6f7a8b',
    live: true,
    url: 'https://checkout.moyasar.com/invoices/3c4b5a69-7d8e-4f10-9a2b-3c4d5e6f7a8b',
    created_at: '2026-11-30T09:30:00.000Z',
    expires_at: '2026-12-03T09:30:00.000Z',
    paid_at: null,
    sent_by: 'Ahmed',
    ...extra
  },
  thread_id: '674a1f2c3d4e5f6789012345',
  channel: { id: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e', type: 'whatsapp', name: 'Support line' },
  contact: { address: '966500000000', phone: '966500000000', name: 'Sara' }
});

const INTRO = `
Wakeel's API lets your own system (CRM, ERP, online shop, custom app) send WhatsApp messages, run OTP
verification, read and answer the conversations of your inbox, keep contacts in sync and follow tickets.

واجهة وكيل تتيح لنظامك (CRM أو ERP أو متجر أو تطبيق) إرسال رسائل واتساب، والتحقق برمز OTP، وقراءة محادثات
صندوق الوارد والرد عليها، ومزامنة جهات الاتصال، ومتابعة التذاكر.

## Authentication
Create a key on the dashboard page **API Keys**. Send it with every request:

\`\`\`
Authorization: Bearer sk_your_api_key
\`\`\`

A key acts as the account owner: it reaches every number and every conversation of the account. Keep it on
your server, never in a browser or mobile app. A dashboard login token (JWT) is accepted on the same
endpoints, with that person's permissions.

## Numbers (channels)
An account can have several numbers: numbers linked by QR (the WhatsApp app scanned a code), as many as the
plan allows, and Meta Cloud API numbers. \`GET /api/v1/channels?include=qr\` lists them all;
\`GET /api/whatsapp/numbers\` lists the QR numbers with who works on each one. Sending endpoints take an
optional \`channelId\`; without it, the message goes out from the default QR number (the oldest connected one).
Meta Cloud numbers must be named with \`channelId\`. A team member limited to some numbers who leaves it out
sends from their own QR number.

## Responses and errors
Success answers are JSON with \`"success": true\`. Failures carry an HTTP status and one of two bodies:
\`{"error": {"message": "...", "code": "..."}}\` (the \`code\` is present for some cases, e.g.
\`REPLY_WINDOW_CLOSED\`, \`CHANNEL_NOT_ALLOWED\`), or \`{"error": "..."}\` for field validation.

| Status | Meaning |
|---|---|
| 400 | A field is missing or invalid, or the action is not possible now |
| 401 | Missing or invalid key |
| 402 | The plan's monthly message limit is reached |
| 403 | The account is disabled, the feature is not in the plan, or the number is not yours |
| 404 | Not found |
| 429 | Rate limit: 30 messages per minute to one recipient; 3 OTPs per 15 minutes to one phone. Headers X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset and Retry-After say when to retry |
| 429 \`QR_NUMBER_BUSY\` | A QR number sends one message at a time, a random few seconds apart (3–8 by default), so WhatsApp does not ban it. When too many of its messages are already waiting, a new one is refused at once: wait the seconds the message says and send it again |
| 429 \`QR_DAILY_LIMIT\` | The QR number sent its messages for today: 1,000 a day unless your account has its own limit, and less for a newly linked phone (from 50 on the first day, growing over two weeks). It can send again tomorrow, or send from another number |

## Customers from your own system
Two ways to put Wakeel's inbox behind a product of your own (a customer portal, an ERP, a mobile app). Both
take who the customer is in your system, and your team sees it in Live Chat:

| Field | Required | What it is |
|---|---|---|
| \`id\` | yes | The customer's id in your system, 1 to 128 characters. The same id is the same conversation |
| \`name\` | no | The conversation's name in Live Chat, up to 80 characters |
| \`email\` | no | Their email |
| \`phone\` | no | Mobile number with the country code, e.g. \`966500000000\` (shown to the team, not verified) |
| \`attributes\` | no | Up to 20 more details for the team, e.g. \`{"company": "Al Ufuq", "plan": "Pro"}\`: keys up to 40 letters, digits, spaces, _ or -; values text, numbers or true/false, up to 200 characters |
| \`hash\` | website widget only | HMAC-SHA256 of \`id\` with the widget's identity secret, in hex, made on your server |

The webhooks give these customers' id back as \`data.contact.user_id\`.

**API channel: your own chat screen.** Create the channel on **Developer Tools → API channels**. Your server
sends each customer message to \`POST /api/v1/api-channels/{id}/messages\` (tag **API channel**) with \`user\` and
\`text\` (or \`media\`). The team answers in Live Chat, with tickets, teams, flows and the AI agent. Each reply
comes to your server as the signed webhook \`message.sent\` (\`data.contact.user_id\` says to whom), and the
conversation can be read at any time with \`GET /api/v1/api-channels/{id}/messages?user_id=…\`. Nothing is
installed in your product.

**Website widget for signed-in users.** On **Website widget → Signed-in users**, switch them on and keep the
widget's identity secret on your server. In the pages your users see after they log in, before the widget's
line (copy it from the dashboard):

\`\`\`html
<script>
  window.WakeelChatUser = {
    id: "12345", hash: "<made on your server>",
    name: "Sara Ahmed", email: "sara@example.com", phone: "966500000000",
    attributes: { company: "Al Ufuq", plan: "Pro" }
  };
</script>
<script src="https://<wakeel server>/api/v1/webchat/widget.js" data-id="<widget id>" async></script>
\`\`\`

The user skips the name and phone form, finds the same conversation on every device, and the team sees who
they are. A single-page app calls \`WakeelChat.identify({ ... })\` after a login and \`WakeelChat.logout()\` after a
logout. "Signed-in users only" hides the widget from everyone who is not logged in. Make the hash on your
server, never in the page (the secret would leak):

\`\`\`js
// Node.js
const hash = crypto.createHmac('sha256', process.env.WAKEEL_WIDGET_SECRET).update(String(user.id)).digest('hex');
\`\`\`

\`\`\`php
// PHP
$hash = hash_hmac('sha256', (string) $user->id, getenv('WAKEEL_WIDGET_SECRET'));
\`\`\`

\`\`\`python
# Python
hash = hmac.new(os.environ["WAKEEL_WIDGET_SECRET"].encode(), str(user.id).encode(), hashlib.sha256).hexdigest()
\`\`\`

## Webhooks (Wakeel calling you)
One format for every channel: WhatsApp (Meta Cloud and QR numbers), Instagram, Messenger, TikTok, the
website widget and API channels. Register an HTTPS endpoint on **Developer Tools → Signed webhooks**, or from your own system
with an API key (\`POST /api/v1/webhooks\`, tag **Webhooks** below). The answer shows the endpoint's signing
\`secret\` **once**: store it.

| Event | Sent when |
|---|---|
| \`message.received\` | A customer sent a message, on any channel |
| \`message.sent\` | A message went to the customer from a Live Chat conversation: a person's reply, a flow step, an automatic reply (any channel). An API channel's product gets the team's replies this way |
| \`message.status\` | A message sent from a WhatsApp Meta Cloud number was sent, delivered, read or failed (Live Chat, the API, campaigns, automatic replies). One per status: an account that sends campaigns gets many |
| \`conversation.opened\` | A ticket was opened on the conversation: the customer wrote, a person or a flow opened it, or the API |
| \`conversation.assigned\` | A person has the conversation now (a human took over): the team's routing, assigned by hand, taken by an agent, a flow's hand-off, or the API. From a flow's hand-off to a team nobody could take yet, \`assignee\` is null and \`team\` is set |
| \`conversation.unassigned\` | The person was removed from the conversation |
| \`conversation.closed\` | Its ticket was closed (by a person, automatically after silence, or the API) |
| \`conversation.reopened\` | Its ticket was reopened (the customer wrote again, a person, or the API) |
| \`conversation.rated\` | The customer rated the closed ticket, from 1 to 5 |
| \`conversation.summarized\` | The AI summary of a closed ticket is ready, a few seconds after the close (accounts that use AI) |
| \`payment.paid\` | A payment link sent from Live Chat was paid in full, as confirmed by the business's own gateway (Moyasar or Tap). \`data.payment.reference\` is the order number the team typed with the link |
| \`payment.expired\` | A payment link ran out unpaid |
| \`payment.canceled\` | The team withdrew an unpaid payment link |
| \`webhook.test\` | You pressed "Send test" (or called \`POST /api/v1/webhooks/{id}/test\`) |

Every call is a \`POST\` with a JSON body in the same envelope:

\`\`\`json
{
  "id": "evt_5f1c2e9a7b3d4c6e8f0a1b2c",
  "type": "message.received",
  "created_at": "2026-11-30T09:30:00.000Z",
  "account_id": "<your account id>",
  "data": { "...": "depends on the type, see Webhooks at the end of this page" }
}
\`\`\`

Headers: \`X-Wakeel-Event\` (the type), \`X-Wakeel-Delivery\` (one id per event and endpoint, the same on
every retry: skip a delivery you already handled), and \`X-Wakeel-Signature\`.

**Verify the signature.** \`X-Wakeel-Signature: t=<unix seconds>,v1=<hex>\` where the hex is
HMAC-SHA256 of \`"<t>.<raw body>"\` with your secret. Compute it over the raw body exactly as received (not
re-serialised JSON), compare in constant time with every \`v1\` (after a secret rotation there are two, for
24 hours), and refuse a \`t\` older than 5 minutes.

\`\`\`js
// Node.js (Express): app.post('/wakeel', express.raw({ type: 'application/json' }), handler)
const crypto = require('crypto');
function isFromWakeel(req, secret) {
  const header = req.get('X-Wakeel-Signature') || '';
  const t = (header.match(/t=(\\d+)/) || [])[1];
  const sigs = [...header.matchAll(/v1=([0-9a-f]{64})/g)].map(m => m[1]);
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(t + '.' + req.body.toString('utf8')).digest('hex');
  return sigs.some(s => crypto.timingSafeEqual(Buffer.from(s, 'hex'), Buffer.from(expected, 'hex')));
}
\`\`\`

\`\`\`php
// PHP
$body = file_get_contents('php://input');
preg_match('/t=(\\d+)/', $_SERVER['HTTP_X_WAKEEL_SIGNATURE'] ?? '', $t);
preg_match_all('/v1=([0-9a-f]{64})/', $_SERVER['HTTP_X_WAKEEL_SIGNATURE'] ?? '', $v1);
$expected = hash_hmac('sha256', ($t[1] ?? '') . '.' . $body, $secret);
$valid = isset($t[1]) && abs(time() - (int) $t[1]) <= 300
  && count(array_filter($v1[1], fn ($s) => hash_equals($expected, $s))) > 0;
\`\`\`

\`\`\`python
# Python (Flask: body = request.get_data())
import hmac, hashlib, re, time
def is_from_wakeel(header, body, secret):
    t = re.search(r"t=(\\d+)", header or "")
    if not t or abs(time.time() - int(t.group(1))) > 300:
        return False
    expected = hmac.new(secret.encode(), t.group(1).encode() + b"." + body, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(expected, s) for s in re.findall(r"v1=([0-9a-f]{64})", header))
\`\`\`

**Answer fast, retries.** Answer with any \`2xx\` within 10 seconds (queue the work and answer first).
Anything else (another status, a timeout, a refused connection) is retried after 1 min, 5 min, 30 min,
2 h, 5 h and 10 h: 7 attempts over about 17.5 hours. Events are not guaranteed to arrive in order: use
\`created_at\`. Every delivery and its attempts are kept 30 days (\`GET /api/v1/webhooks/{id}/deliveries\`),
and one can be sent again (\`…/resend\`). An endpoint that keeps failing for more than 24 hours (20 failed
attempts or more in a row) is **disabled**: the dashboard shows why; turn it back on with
\`PATCH /api/v1/webhooks/{id}\` \`{"enabled": true}\`.

**Replying.** With \`data.thread_id\`: \`POST /api/v1/chat/threads/{thread_id}/messages\` (any channel of Live
Chat). Messages to a QR number have no conversation in Wakeel (\`thread_id\` is null): send with
\`POST /api/v1/message/send\` to \`data.contact.phone\`.

**A bot and a human team.** When \`conversation.assigned\` arrives (or \`message.received\` has a non-null
\`data.assignee\`), a person has the conversation: stop answering automatically until
\`conversation.unassigned\` or \`conversation.closed\`. If the team's routing assigns every new conversation at
once, \`conversation.assigned\` follows the first message right away: set the team's routing to manual to let
the bot answer first and hand over with \`POST /api/v1/tickets/{id}/assign\`. Turn off Wakeel's own automatic
replies (flows, auto replies, AI agent) on the channels your bot answers, so that only one of them replies;
\`data.flow_handled\` is true when a Wakeel flow already answered a message.

**Example: a bot and a CRM on the same account.** Each registers its own endpoint, with its own secret and
events. The bot: \`message.received\`, \`conversation.assigned\`, \`conversation.unassigned\`, \`conversation.closed\`,
\`conversation.reopened\`. The CRM: \`message.received\`, \`message.sent\`, \`message.status\`, \`conversation.opened\`,
\`conversation.assigned\`, \`conversation.closed\`, \`conversation.reopened\`, \`conversation.rated\`, \`conversation.summarized\`.

| What happens | The bot | The CRM |
|---|---|---|
| A customer writes for the first time | \`message.received\` with \`assignee\` null: answers with \`POST /api/v1/chat/threads/{thread_id}/messages\` | \`conversation.opened\`: creates its record keyed on \`data.ticket.id\`; \`message.received\`: adds it to the customer's timeline |
| The bot's answer goes out | nothing | \`message.sent\`, then \`message.status\` \`delivered\` and \`read\` |
| The customer asks for a person | calls \`POST /api/v1/tickets/{ticket_id}/assign\`; \`conversation.assigned\`: stops answering | \`conversation.assigned\`: shows who handles it |
| The person answers and closes | \`conversation.closed\`: may answer this customer again | \`message.sent\`, \`conversation.closed\`, then \`conversation.summarized\` a few seconds later |
| The customer rates the service | nothing (the rating is not a message) | \`conversation.rated\` |
| The customer writes again soon after | \`message.received\` | \`conversation.reopened\` and \`message.received\` |

Not sent as \`message.received\`: answers to Wakeel's rating request (they come as \`conversation.rated\`), messages Meta's own AI agent
answers (standby), WhatsApp QR groups and status updates.
`;

function buildSpec(serverUrl = 'http://localhost:3000') {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Wakeel API',
      version: '1.0.0',
      description: INTRO.trim(),
      contact: { name: 'Wakeel support' }
    },
    servers: [{ url: serverUrl.replace(/\/+$/, ''), description: 'This server' }],
    security: [{ apiKey: [] }],
    tags: [
      { name: 'Messages', description: 'Send a message to any phone number from one of your numbers' },
      { name: 'Templates', description: 'Your saved message templates (text with {{variables}}, optional image or PDF) and sending them' },
      { name: 'OTP', description: 'One-time codes over WhatsApp: generate, send and verify' },
      { name: 'Inbox', description: 'Read the conversations of Live Chat and reply from your own system (needs the Live Chat feature)' },
      { name: 'Contacts', description: 'Contacts and contact groups (the audience of campaigns)' },
      { name: 'Channels', description: 'Your numbers and channels' },
      { name: 'API channel', description: 'Your own chat screen (an app, a portal, an ERP): send your customers\' messages to Live Chat and read their conversation. The team\'s replies come as the message.sent webhook' },
      { name: 'Tickets', description: 'Support tickets opened on conversations' },
      { name: 'Webhooks', description: 'Endpoints that receive signed events (message.received, conversation.assigned…), and their delivery log. A partner\'s "connect" button can register itself with the account\'s API key. Owner only: an API key, or the owner\'s dashboard login (team members are refused).' }
    ],
    paths: {
      // ── Messages ─────────────────────────────────────────────────────────────────────────────────
      '/api/v1/message/send': {
        post: sendOperation('Send a text message',
          'Sends a plain text message (up to 4000 characters). The message is counted in the plan\'s monthly quota and recorded in the Live Chat conversation of Meta Cloud numbers.',
          jsonBody({
            type: 'object', required: ['phone', 'message'],
            properties: { phone: PHONE, message: { type: 'string', minLength: 1, maxLength: 4000 }, channelId: CHANNEL_ID }
          }, { phone: '966500000000', message: 'Your order #1234 is on its way.', channelId: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e' }))
      },
      '/api/v1/message/send-media': {
        post: sendOperation('Send an image or PDF by URL',
          'The file is fetched from a public URL and sent with an optional caption. QR-connected numbers only (Meta Cloud numbers: use upload-media on the dashboard, or a template with media).',
          jsonBody({
            type: 'object', required: ['phone', 'type', 'url'],
            properties: { phone: PHONE, type: { type: 'string', enum: ['image', 'pdf'] }, url: { type: 'string', format: 'uri' }, caption: { type: 'string', maxLength: 1024 }, channelId: CHANNEL_ID }
          }, { phone: '966500000000', type: 'pdf', url: 'https://yourshop.com/invoices/INV-001.pdf', caption: 'Invoice INV-001' }),
          { 200: okResponse('Media message sent successfully') })
      },
      '/api/v1/message/upload-media': {
        post: sendOperation('Upload and send a file',
          'Same as send-media, with the file in the request (multipart, up to 10 MB) instead of a URL.',
          formBody({
            type: 'object', required: ['file', 'phone', 'type'],
            properties: { file: { type: 'string', format: 'binary' }, phone: PHONE, type: { type: 'string', enum: ['image', 'pdf'] }, caption: { type: 'string', maxLength: 1024 }, channelId: CHANNEL_ID }
          }),
          { 200: okResponse('Media message sent successfully') })
      },
      '/api/v1/message/send-buttons': {
        post: sendOperation('Send a message with buttons',
          'Text with 1 to 3 buttons. `reply` buttons send their text back when tapped; `url` buttons open a link. Also accepts multipart/form-data with an `image` file and `buttons` as a JSON string.',
          jsonBody({
            type: 'object', required: ['phone', 'text', 'buttons'],
            properties: {
              phone: PHONE,
              text: { type: 'string', minLength: 1, maxLength: 4000 },
              buttons: {
                type: 'array', minItems: 1, maxItems: 3,
                items: { type: 'object', required: ['text'], properties: { id: { type: 'string' }, text: { type: 'string' }, type: { type: 'string', enum: ['reply', 'url'], default: 'reply' }, url: { type: 'string', format: 'uri' } } }
              },
              channelId: CHANNEL_ID
            }
          }, { phone: '966500000000', text: 'Was your issue solved?', buttons: [{ id: 'yes', text: 'Yes' }, { id: 'no', text: 'No' }, { text: 'Open ticket', type: 'url', url: 'https://yourshop.com/support' }] }),
          { 200: okResponse('Interactive message sent successfully') })
      },
      '/api/v1/message/send-list': {
        post: sendOperation('Send a list message',
          'A message with a button that opens a list of options grouped in sections. The chosen row\'s `rowId` comes back as the customer\'s reply.',
          jsonBody({
            type: 'object', required: ['phone', 'title', 'body', 'buttonText', 'sections'],
            properties: {
              phone: PHONE,
              title: { type: 'string', maxLength: 60 },
              body: { type: 'string', maxLength: 1024 },
              buttonText: { type: 'string', maxLength: 20 },
              sections: {
                type: 'array', minItems: 1,
                items: {
                  type: 'object', required: ['title', 'rows'],
                  properties: {
                    title: { type: 'string', maxLength: 24 },
                    rows: { type: 'array', minItems: 1, items: { type: 'object', required: ['rowId', 'title'], properties: { rowId: { type: 'string' }, title: { type: 'string', maxLength: 24 }, description: { type: 'string', maxLength: 72 } } } }
                  }
                }
              },
              channelId: CHANNEL_ID
            }
          }, { phone: '966500000000', title: 'Our menu', body: 'Choose a dish', buttonText: 'Show menu', sections: [{ title: 'Main', rows: [{ rowId: 'kabsa', title: 'Kabsa', description: 'With chicken' }, { rowId: 'mandi', title: 'Mandi' }] }] }),
          { 200: okResponse('List message sent successfully') })
      },
      '/api/v1/message/send-location': {
        post: sendOperation('Send a location',
          'A map pin with an optional name and address. QR-connected numbers only.',
          jsonBody({
            type: 'object', required: ['phone', 'latitude', 'longitude'],
            properties: { phone: PHONE, latitude: { type: 'number', minimum: -90, maximum: 90 }, longitude: { type: 'number', minimum: -180, maximum: 180 }, name: { type: 'string', maxLength: 100 }, address: { type: 'string', maxLength: 200 }, channelId: CHANNEL_ID }
          }, { phone: '966500000000', latitude: 24.7136, longitude: 46.6753, name: 'Our shop', address: 'King Fahd Road, Riyadh' }),
          { 200: okResponse('Location sent successfully') })
      },
      '/api/v1/message/send-meta-template': {
        post: sendOperation('Send an approved Meta template',
          'Meta Cloud numbers only: sends one of the templates approved in Meta Business Manager, by name and language. `components` follows the Meta Cloud API format for header, body and button parameters. Needed to start a conversation with a customer who has not written to you in the last 24 hours.',
          jsonBody({
            type: 'object', required: ['phone', 'templateName', 'languageCode', 'channelId'],
            properties: {
              phone: PHONE,
              templateName: { type: 'string', example: 'order_update' },
              languageCode: { type: 'string', example: 'ar' },
              components: { type: 'array', description: 'Meta Cloud API template components (parameters of header, body, buttons)', items: { type: 'object' } },
              channelId: CHANNEL_ID,
              previewText: { type: 'string', maxLength: 4000, description: 'The text as the customer sees it, shown in the Live Chat conversation' }
            }
          }, {
            phone: '966500000000', templateName: 'order_update', languageCode: 'ar', channelId: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e',
            components: [{ type: 'body', parameters: [{ type: 'text', text: 'Sara' }, { type: 'text', text: '1234' }] }],
            previewText: 'مرحباً Sara، طلبك 1234 في الطريق'
          }),
          { 200: jsonResponse('Done', { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, metaMessageId: { type: 'string', description: 'Meta\'s message id (wamid), the key of delivery status webhooks' } } }, { success: true, message: 'Template sent successfully', metaMessageId: 'wamid.HBgMOTY2NTAwMDAwMDAwFQIAERgSNzY4QUFCQzAwMDAwMDAwMAA=' }) })
      },
      '/api/v1/message/send-flow': {
        post: sendOperation('Send a WhatsApp Flow',
          'Meta Cloud numbers only: a message with a button that opens one of your published WhatsApp Flows (forms inside WhatsApp).',
          jsonBody({
            type: 'object', required: ['phone', 'flowId', 'flowCta', 'flowBody', 'channelId'],
            properties: {
              phone: PHONE,
              flowId: { type: 'string', description: 'The flow id in Meta' },
              flowCta: { type: 'string', description: 'Button text', example: 'Book now' },
              flowBody: { type: 'string', description: 'Message text above the button' },
              flowFooter: { type: 'string' },
              flowScreen: { type: 'string', description: 'The first screen of the flow to open' },
              channelId: CHANNEL_ID
            }
          }),
          { 200: okResponse('Flow message sent successfully') })
      },

      // ── Templates ────────────────────────────────────────────────────────────────────────────────
      '/api/v1/templates/send': {
        post: {
          tags: ['Templates'], summary: 'Send a saved template',
          description: 'Sends one of your saved templates (GET /api/v1/templates), filling its `{{variables}}`. A template with media is sent as image or PDF with the text as caption. Goes out from the QR number named with `channelId`, or your default QR number.',
          requestBody: jsonBody({
            type: 'object', required: ['phone', 'templateId'],
            properties: {
              phone: { ...PHONE, pattern: '^[0-9]{10,15}$' },
              templateId: UUID,
              variables: { type: 'object', additionalProperties: { type: 'string' }, description: 'Values for {{name}} placeholders', example: { name: 'Sara', order: '1234' } },
              channelId: CHANNEL_ID
            }
          }),
          responses: { ...SEND_ERRORS, 200: okResponse('Message sent successfully'), 404: errorRef('NotFound') }
        }
      },
      '/api/v1/templates': {
        get: operation('Templates', 'List templates', 'Your saved templates, newest first. Needs the Templates feature.',
          { 200: jsonResponse('Templates', dataOf({ type: 'array', items: ref('Template') }, { meta: ref('PageMeta') })) },
          { parameters: [page(), limit(20)] }),
        post: operation('Templates', 'Create a template', 'A name, the text (with optional `{{variables}}`) and an optional image or PDF.',
          { 201: jsonResponse('Created', dataOf(ref('Template'))) },
          { requestBody: formBody({ type: 'object', required: ['name', 'content'], properties: { name: { type: 'string', maxLength: 100 }, content: { type: 'string', maxLength: 4000 }, media: { type: 'string', format: 'binary' } } }) })
      },
      '/api/v1/templates/{id}': {
        put: operation('Templates', 'Update a template', 'Name and text are required; a new file replaces the old one.',
          { 200: jsonResponse('Updated', dataOf(ref('Template'))), 404: errorRef('NotFound') },
          { parameters: [idParam('Template id')], requestBody: formBody({ type: 'object', required: ['name', 'content'], properties: { name: { type: 'string' }, content: { type: 'string' }, media: { type: 'string', format: 'binary' } } }) }),
        delete: operation('Templates', 'Delete a template', '', { 200: okResponse('Template deleted'), 404: errorRef('NotFound') }, { parameters: [idParam('Template id')] })
      },

      // ── OTP ──────────────────────────────────────────────────────────────────────────────────────
      '/api/v1/otp/send': {
        post: {
          tags: ['OTP'], summary: 'Send a one-time code',
          description: 'Generates a 6-digit code, sends it over WhatsApp from the QR number named with `channelId` (or your default QR number) and keeps it for **5 minutes**. At most 3 codes per 15 minutes to one phone. The code itself is not returned: verify it with /api/v1/otp/verify.',
          requestBody: jsonBody({ type: 'object', required: ['phone'], properties: { phone: { type: 'string', pattern: '^\\+?[1-9]\\d{1,14}$', description: 'E.164, with or without +', example: '966500000000' }, channelId: { type: 'string', description: 'The QR number to send from (GET /api/whatsapp/numbers). Omit it for your default QR number.', example: '5b7c2e1a-3d4f-4a6b-8c9d-0e1f2a3b4c5d' } } }),
          responses: { ...SEND_ERRORS, 200: okResponse('OTP sent successfully') }
        }
      },
      '/api/v1/otp/verify': {
        post: {
          tags: ['OTP'], summary: 'Verify a one-time code',
          description: 'Checks the code the customer typed. A correct code is accepted once and then discarded. 400 when it is wrong, expired or was never sent.',
          requestBody: jsonBody({ type: 'object', required: ['phone', 'code'], properties: { phone: { type: 'string', pattern: '^\\+?[1-9]\\d{1,14}$', example: '966500000000' }, code: { type: 'string', minLength: 6, maxLength: 6, example: '481726' } } }),
          responses: { ...COMMON_ERRORS, 200: okResponse('OTP verified successfully'), 400: jsonResponse('Wrong, expired or unknown code', ref('Error'), { error: { message: 'Invalid OTP code' } }) }
        }
      },

      // ── Inbox ────────────────────────────────────────────────────────────────────────────────────
      '/api/v1/chat/threads': {
        get: operation('Inbox', 'List conversations',
          'Conversations of all your channels, most recent first, 50 per page. `search` matches the customer\'s name or phone. Needs the Live Chat feature.',
          { 200: jsonResponse('Conversations', dataOf({ type: 'object', properties: { threads: { type: 'array', items: ref('Thread') }, pagination: ref('Pagination') } })) },
          {
            parameters: [
              page(), limit(50),
              { name: 'search', in: 'query', schema: { type: 'string', maxLength: 60 }, description: 'Part of the name or phone' },
              { name: 'channelId', in: 'query', schema: { type: 'string' }, description: 'Only this number / channel' },
              { name: 'tagId', in: 'query', schema: { type: 'string' }, description: 'Only conversations with this tag' },
              { name: 'stageId', in: 'query', schema: { type: 'string' }, description: 'Only this pipeline stage (`none` = without a stage)' }
            ]
          })
      },
      '/api/v1/chat/threads/{threadId}': {
        get: operation('Inbox', 'One conversation', 'The conversation with its channel.',
          { 200: jsonResponse('Conversation', dataOf(ref('Thread'))), 404: errorRef('NotFound') }, { parameters: [threadIdParam] })
      },
      '/api/v1/chat/threads/{threadId}/messages': {
        get: operation('Inbox', 'Messages of a conversation',
          'Newest page first, each page returned in chronological order (oldest to newest). Reading a page marks the conversation as read.',
          { 200: jsonResponse('Messages', dataOf({ type: 'object', properties: { messages: { type: 'array', items: ref('Message') }, pagination: ref('Pagination') } })) },
          { parameters: [threadIdParam, page(), limit(50)] }),
        post: operation('Inbox', 'Reply in a conversation',
          'Sends a message to the customer of this conversation from the number it belongs to, and records it in Live Chat. For a file, upload it first with /api/v1/chat/upload (or use any public URL) and pass `hasMedia`, `mediaUrl`, `mediaMime` and the matching `type`. `isInternal: true` saves a team note that the customer never sees. Instagram, Messenger and TikTok conversations accept replies only within the platform\'s window after the customer\'s last message (`REPLY_WINDOW_CLOSED`).',
          {
            200: jsonResponse('The saved message', dataOf(ref('Message'))),
            400: jsonResponse('Reply window closed, or limit reached', ref('Error'), { error: { code: 'REPLY_WINDOW_CLOSED', message: 'This platform allows replies only within 24 hours of the customer\'s last message. The conversation continues when the customer writes again.' } })
          },
          {
            parameters: [threadIdParam],
            requestBody: jsonBody({
              type: 'object',
              properties: {
                content: { type: 'string', description: 'Text, or the caption of a file' },
                type: { type: 'string', enum: ['text', 'image', 'document', 'audio', 'video'], default: 'text' },
                hasMedia: { type: 'boolean', default: false },
                mediaUrl: { type: 'string', format: 'uri' },
                mediaMime: { type: 'string', example: 'application/pdf' },
                isInternal: { type: 'boolean', default: false, description: 'A team note, not sent to the customer' }
              }
            }, { content: 'Hello! Your order #1234 arrives tomorrow between 2 and 5 PM.', type: 'text' })
          })
      },
      '/api/v1/chat/threads/{threadId}/name': {
        put: operation('Inbox', 'Rename the customer', 'Sets the customer\'s display name in the conversation and in Contacts. The name from their WhatsApp profile no longer replaces it.',
          { 200: jsonResponse('Renamed', { type: 'object', properties: { success: { type: 'boolean' }, contactName: { type: 'string' } } }), 404: errorRef('NotFound') },
          { parameters: [threadIdParam], requestBody: jsonBody({ type: 'object', required: ['name'], properties: { name: { type: 'string', maxLength: 100 } } }, { name: 'Sara Mohammed' }) })
      },
      '/api/v1/chat/threads/{threadId}/tags': {
        put: operation('Inbox', 'Set the tags of a conversation', 'Replaces the conversation\'s tags with these ids (tags are defined on the dashboard, GET /api/v1/chat/tags).',
          { 200: jsonResponse('Tags set', dataOf({ type: 'object', properties: { tagIds: { type: 'array', items: { type: 'string' } } } })) },
          { parameters: [threadIdParam], requestBody: jsonBody({ type: 'object', required: ['tagIds'], properties: { tagIds: { type: 'array', items: { type: 'string' } } } }, { tagIds: ['vip', 'returns'] }) })
      },
      '/api/v1/chat/threads/{threadId}/stage': {
        put: operation('Inbox', 'Move a conversation to a pipeline stage', 'Sets the stage (`null` removes it). Stages are defined on the dashboard, GET /api/v1/chat/stages.',
          { 200: jsonResponse('Stage set', dataOf({ type: 'object', properties: { stageId: { type: ['string', 'null'] } } })) },
          { parameters: [threadIdParam], requestBody: jsonBody({ type: 'object', properties: { stageId: { type: ['string', 'null'] } } }, { stageId: 'negotiation' }) })
      },
      '/api/v1/chat/tags': {
        get: operation('Inbox', 'Conversation tags', 'The tags defined for the account, to label conversations with.',
          { 200: jsonResponse('Tags', dataOf({ type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, color: { type: 'string' } } } })) })
      },
      '/api/v1/chat/stages': {
        get: operation('Inbox', 'Pipeline stages', 'The pipeline configuration: the stages conversations move through.',
          { 200: jsonResponse('Stages', dataOf({ type: 'object', properties: { stages: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, color: { type: 'string' } } } } } })) })
      },
      '/api/v1/chat/upload': {
        post: operation('Inbox', 'Upload a file for a reply', 'Stores a file and returns its URL, to pass as `mediaUrl` when replying.',
          { 200: jsonResponse('Uploaded', { type: 'object', properties: { success: { type: 'boolean' }, mediaUrl: { type: 'string', format: 'uri' }, mimetype: { type: 'string' }, originalName: { type: 'string' } } }, { success: true, mediaUrl: 'https://api.example.com/uploads/chat/chat-1764320000000.pdf', mimetype: 'application/pdf', originalName: 'invoice.pdf' }) },
          { requestBody: formBody({ type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } }) })
      },

      // ── Contacts ─────────────────────────────────────────────────────────────────────────────────
      '/api/contacts': {
        get: operation('Contacts', 'List contacts', 'All contacts of the account, newest first (no paging). `groupId=unassigned` lists contacts without a group.',
          { 200: jsonResponse('Contacts', dataOf({ type: 'array', items: ref('Contact') })) },
          { parameters: [{ name: 'search', in: 'query', schema: { type: 'string' }, description: 'Part of the name or phone' }, { name: 'groupId', in: 'query', schema: { type: 'string' }, description: 'A group id, or `unassigned`' }] }),
        post: operation('Contacts', 'Create a contact', 'Name and phone are required. `metadata` holds your own fields (customer id, city, …) and they can be used as campaign variables. The name also updates the customer\'s conversations.',
          { 201: jsonResponse('Created', dataOf(ref('Contact'))) },
          { requestBody: jsonBody({ type: 'object', required: ['name', 'phone'], properties: { name: { type: 'string' }, phone: PHONE, email: { type: 'string', format: 'email' }, groupId: UUID, metadata: { type: 'object', additionalProperties: true } } }, { name: 'Sara Mohammed', phone: '966501111111', email: 'sara@example.com', metadata: { customerId: 'C-1001', city: 'Riyadh' } }) })
      },
      '/api/contacts/{id}': {
        put: operation('Contacts', 'Update a contact', 'Only the fields you send change.',
          { 200: jsonResponse('Updated', dataOf(ref('Contact'))), 404: errorRef('NotFound') },
          { parameters: [idParam('Contact id')], requestBody: jsonBody({ type: 'object', properties: { name: { type: 'string' }, phone: PHONE, email: { type: 'string', format: 'email' }, groupId: { type: ['string', 'null'] }, metadata: { type: 'object', additionalProperties: true } } }, { name: 'Sara Ahmed', groupId: null }) }),
        delete: operation('Contacts', 'Delete a contact', '', { 200: okResponse('Contact deleted successfully'), 404: errorRef('NotFound') }, { parameters: [idParam('Contact id')] })
      },
      '/api/contacts/groups': {
        get: operation('Contacts', 'List contact groups', 'Groups with the number of contacts in each.',
          { 200: jsonResponse('Groups', dataOf({ type: 'array', items: ref('ContactGroup') })) }),
        post: operation('Contacts', 'Create a contact group', '', { 201: jsonResponse('Created', dataOf(ref('ContactGroup'))) },
          { requestBody: jsonBody({ type: 'object', required: ['name'], properties: { name: { type: 'string' }, description: { type: 'string' } } }, { name: 'VIP customers' }) })
      },
      '/api/contacts/groups/{id}': {
        put: operation('Contacts', 'Update a contact group', '', { 200: jsonResponse('Updated', dataOf(ref('ContactGroup'))), 404: errorRef('NotFound') },
          { parameters: [idParam('Group id')], requestBody: jsonBody({ type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } } }) }),
        delete: operation('Contacts', 'Delete a contact group', 'Its contacts stay, without a group.', { 200: okResponse('Group deleted successfully'), 404: errorRef('NotFound') }, { parameters: [idParam('Group id')] })
      },
      '/api/contacts/import': {
        post: operation('Contacts', 'Import contacts from a file', 'A CSV or Excel file with columns name, phone (and optional email); every row becomes a contact, in the group if one is given.',
          { 200: jsonResponse('Imported', { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, data: { type: 'object', properties: { count: { type: 'integer' } } } } }, { success: true, message: 'Imported 120 contacts successfully', data: { count: 120 } }) },
          { requestBody: formBody({ type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, groupId: UUID } }) })
      },

      // ── Channels ─────────────────────────────────────────────────────────────────────────────────
      '/api/v1/channels': {
        get: operation('Channels', 'List your numbers and channels', 'Every Live Chat channel of the account: Meta Cloud numbers (META_CLOUD), website widgets (WEBCHAT), Instagram, Messenger and TikTok accounts, API channels (API); with `include=qr`, the numbers linked by QR (BAILEYS) too. Use the `id` as `channelId` elsewhere.',
          { 200: jsonResponse('Channels', dataOf({ type: 'array', items: ref('Channel') })) },
          { parameters: [{ name: 'include', in: 'query', schema: { type: 'string', enum: ['qr'] }, description: '`qr` adds the numbers linked by QR' }] })
      },
      '/api/whatsapp/numbers': {
        get: operation('Channels', 'List your QR numbers', 'The numbers linked by QR that you may see, with their state, who linked each one and who works on it (team members whose number it is, teams). `limits` is the plan\'s QR number limit (null for team members who do not manage numbers): every number not removed counts, whoever linked it.',
          { 200: jsonResponse('QR numbers', dataOf(ref('QrNumberList'))) }),
        post: operation('Channels', 'Link a new QR number', 'Adds a number and starts its QR (read it from GET /api/whatsapp/numbers/{channelId}/qr and scan it in WhatsApp > Linked devices). 402 `LIMIT_REACHED` when the plan\'s QR numbers are used up: buy a QR number add-on in Billing. A team member allowed to link their own number gets it as their number; they link one only once (409 `OWN_NUMBER_EXISTS`: scan it again with /connect).',
          { 201: jsonResponse('Linking started', dataOf({ type: 'object', properties: { channelId: UUID, status: { type: 'string', const: 'CONNECTING' }, number: ref('QrNumber') } })), 402: jsonResponse('Plan limit reached', ref('Error'), { error: { code: 'LIMIT_REACHED', message: 'Your account includes 1 numbers linked by QR. Buy an add-on from Billing or upgrade the plan.' } }) },
          { requestBody: jsonBody({ type: 'object', properties: { name: { type: 'string', maxLength: 60, description: 'A label, e.g. Sales' }, members: { type: 'array', items: UUID, description: 'Team members who work on this number (their number becomes it)' } } }, { name: 'Sales', members: ['7c9e6679-7425-40de-944b-e07fc1f90ae7'] }) })
      },
      '/api/whatsapp/numbers/{channelId}': {
        put: operation('Channels', 'Rename a QR number or choose who works on it', '`members` replaces the team members on the number: each one\'s number becomes this one, and those left out lose it.',
          { 200: jsonResponse('Updated', dataOf(ref('QrNumber'))), 404: errorRef('NotFound') },
          { parameters: [{ name: 'channelId', in: 'path', required: true, schema: UUID, description: 'The QR number (`id` from GET /api/whatsapp/numbers)' }], requestBody: jsonBody({ type: 'object', properties: { name: { type: 'string', maxLength: 60 }, members: { type: 'array', items: UUID } } }, { name: 'Riyadh branch', members: [] }) }),
        delete: operation('Channels', 'Remove a QR number', 'Logs its phone out and takes it off the account: nobody works on it any more and it stops counting against the plan. Its messages and campaigns stay in the reports.',
          { 200: jsonResponse('Removed', dataOf({ type: 'object', properties: { channelId: UUID, status: { type: 'string', const: 'REMOVED' } } })), 404: errorRef('NotFound') },
          { parameters: [{ name: 'channelId', in: 'path', required: true, schema: UUID, description: 'The QR number (`id` from GET /api/whatsapp/numbers)' }] })
      },
      '/api/whatsapp/numbers/{channelId}/connect': {
        post: operation('Channels', 'Scan a QR number again', 'A new QR for the number; a phone linked on it is logged out first.',
          { 200: jsonResponse('Linking started', dataOf({ type: 'object', properties: { channelId: UUID, status: { type: 'string', const: 'CONNECTING' } } })), 404: errorRef('NotFound') },
          { parameters: [{ name: 'channelId', in: 'path', required: true, schema: UUID, description: 'The QR number (`id` from GET /api/whatsapp/numbers)' }] })
      },
      '/api/whatsapp/numbers/{channelId}/disconnect': {
        post: operation('Channels', 'Unlink a QR number\'s phone', 'Logs the phone out. The number stays on the account, ready to be scanned again.',
          { 200: jsonResponse('Unlinked', dataOf({ type: 'object', properties: { channelId: UUID, status: { type: 'string', const: 'DISCONNECTED' } } })), 404: errorRef('NotFound') },
          { parameters: [{ name: 'channelId', in: 'path', required: true, schema: UUID, description: 'The QR number (`id` from GET /api/whatsapp/numbers)' }] })
      },
      '/api/whatsapp/numbers/{channelId}/qr': {
        get: operation('Channels', 'Read a QR number\'s code', 'The QR to scan now (null when the number is connected or no linking was started) and the number\'s state. A new code comes every ~40 seconds: read it again until `status` is CONNECTED. `error` ALREADY_LINKED: the phone scanned is already linked on another of your numbers.',
          { 200: jsonResponse('QR', dataOf({ type: 'object', properties: { qr: { type: ['string', 'null'] }, status: { type: 'string', enum: ['CONNECTING', 'CONNECTED', 'DISCONNECTED'] }, phoneNumber: { type: ['string', 'null'] }, error: { type: ['string', 'null'] } } })), 404: errorRef('NotFound') },
          { parameters: [{ name: 'channelId', in: 'path', required: true, schema: UUID, description: 'The QR number (`id` from GET /api/whatsapp/numbers)' }] })
      },
      '/api/whatsapp/numbers/{channelId}/groups': {
        get: operation('Channels', 'List a QR number\'s WhatsApp groups', 'The groups the number\'s phone is in. Send to a group with its `id` as `phone`.',
          { 200: jsonResponse('Groups', dataOf({ type: 'array', items: { type: 'object', properties: { id: { type: 'string', example: '120363025246125486@g.us' }, name: { type: 'string' }, participantsCount: { type: 'integer' } } } })), 404: errorRef('NotFound') },
          { parameters: [{ name: 'channelId', in: 'path', required: true, schema: UUID, description: 'The QR number (`id` from GET /api/whatsapp/numbers)' }] })
      },
      // ── API channel ────────────────────────────────────────────────────────────────────────
      '/api/v1/api-channels': {
        get: operation('API channel', 'List your API channels', 'The API channels of the account (made on Developer Tools → API channels). `id` is the channel to send to.',
          { 200: jsonResponse('API channels', dataOf({ type: 'array', items: ref('ApiChannel') }), { success: true, data: [{ id: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e', name: 'Mobile app', enabled: true, createdAt: '2026-12-07T09:30:00.000Z' }] }) })
      },
      '/api/v1/api-channels/{id}/messages': {
        post: operation('API channel', 'Send a customer message to Live Chat',
          'A message your customer wrote in your product. It reaches Live Chat like a WhatsApp message (ticket, team, working hours, flows, AI agent), in the conversation of `user.id`. `user` is checked strictly: a wrong field is a 400 that names it. Give `message_id` (your own id of the message) to make a retry safe: the same id is taken once (`duplicate: true`). The team\'s replies come as the webhook `message.sent`.',
          { 201: jsonResponse('Received', dataOf(ref('ApiChannelReceived')), { success: true, data: { thread_id: '674a1f2c3d4e5f6789012345', external_id: 'apiin.2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e.msg-8812', duplicate: false, flow_handled: false } }),
            404: errorRef('NotFound'), 409: jsonResponse('The channel is switched off in the dashboard', ref('Error'), { success: false, error: { message: 'This API channel is switched off in the dashboard', code: 'CHANNEL_OFF' } }) },
          {
            parameters: [idParam('API channel id (GET /api/v1/api-channels)')],
            requestBody: jsonBody(ref('ApiChannelMessageIn'), {
              user: { id: '12345', name: 'Sara Ahmed', email: 'sara@example.com', phone: '966500000000', attributes: { company: 'Al Ufuq', plan: 'Pro' } },
              text: 'My invoice shows the wrong amount',
              message_id: 'msg-8812'
            })
          }),
        get: operation('API channel', 'Read a customer\'s conversation',
          'The messages of `user_id`\'s conversation, oldest first, without the team\'s notes: what the customer sent and what the team, a flow or an automatic reply sent. Without `after`: the latest `limit` messages. With `after`: the next `limit` messages after that time (keep the last `created_at` to read on).',
          { 200: jsonResponse('Messages', dataOf({ type: 'object', properties: { thread_id: { type: ['string', 'null'] }, messages: { type: 'array', items: ref('ApiChannelMessage') } } }), {
            success: true,
            data: {
              thread_id: '674a1f2c3d4e5f6789012345',
              messages: [
                { id: '674a1f2c3d4e5f6789012399', direction: 'inbound', from: 'customer', type: 'text', text: 'My invoice shows the wrong amount', options: null, link: null, media_url: null, mime_type: null, status: 'delivered', created_at: '2026-12-07T09:30:00.000Z' },
                { id: '674a1f2c3d4e5f67890123a0', direction: 'outbound', from: 'agent', type: 'text', text: 'Sorry about that, we are fixing it now', options: null, link: null, media_url: null, mime_type: null, status: 'sent', created_at: '2026-12-07T09:32:10.000Z' }
              ]
            }
          }), 404: errorRef('NotFound') },
          {
            parameters: [
              idParam('API channel id (GET /api/v1/api-channels)'),
              { name: 'user_id', in: 'query', required: true, schema: { type: 'string' }, description: 'The customer\'s id in your system (`user.id` you sent)' },
              { name: 'after', in: 'query', schema: DATE, description: 'Only messages after this time' },
              { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 }, description: 'How many messages' }
            ]
          })
      },
      '/api/v1/meta/channels': {
        get: operation('Channels', 'List Meta Cloud numbers', 'Only the Meta Cloud API numbers, with their Meta ids (phone_number_id, WABA id).',
          { 200: jsonResponse('Meta channels', dataOf({ type: 'array', items: ref('MetaChannel') })) })
      },

      // ── Tickets ──────────────────────────────────────────────────────────────────────────────────
      '/api/v1/tickets': {
        get: operation('Tickets', 'List tickets', 'Tickets of the account, most recently updated first, with the customer\'s name and phone. Needs the Live Chat feature.',
          { 200: jsonResponse('Tickets', dataOf({ type: 'array', items: ref('Ticket') }, { meta: ref('Pagination') })) },
          {
            parameters: [
              { name: 'status', in: 'query', schema: { type: 'string' }, description: 'One or more of OPEN, PENDING, RESOLVED, CLOSED separated by commas, or ACTIVE (= OPEN and PENDING)', example: 'ACTIVE' },
              { name: 'channelId', in: 'query', schema: { type: 'string' } },
              { name: 'assignedToId', in: 'query', schema: { type: 'string' }, description: 'A team member id, or `none` for unassigned' },
              { name: 'categoryId', in: 'query', schema: { type: 'string' }, description: 'A category id, or `none`' },
              { name: 'threadId', in: 'query', schema: OBJECT_ID, description: 'Tickets of one conversation' },
              { name: 'search', in: 'query', schema: { type: 'string', maxLength: 60 }, description: 'Ticket number, subject, or the customer\'s name or phone' },
              page(), limit(50, 100)
            ]
          }),
        post: operation('Tickets', 'Open a ticket', 'Opens a ticket on a conversation by hand. 409 when the conversation already has an active ticket (its data is returned).',
          { 201: jsonResponse('Opened', dataOf(ref('Ticket'))), 404: errorRef('NotFound'), 409: jsonResponse('An active ticket exists', { type: 'object', properties: { error: ref('ErrorBody'), data: ref('Ticket') } }) },
          { requestBody: jsonBody({ type: 'object', required: ['channelId', 'threadId'], properties: { channelId: UUID, threadId: OBJECT_ID, subject: { type: 'string', maxLength: 200 }, categoryId: UUID, assignedToId: { type: ['string', 'null'], description: 'A team member id, null for nobody; omitted = the team\'s routing' }, crmClientId: { type: 'string', description: 'The customer\'s id in your CRM' } } }, { channelId: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e', threadId: '66a1f2c3d4e5f67890123456', subject: 'Late delivery', crmClientId: 'C-1001' }) })
      },
      '/api/v1/tickets/{id}': {
        get: operation('Tickets', 'One ticket', '', { 200: jsonResponse('Ticket', dataOf(ref('Ticket'))), 404: errorRef('NotFound') }, { parameters: [idParam('Ticket id')] }),
        patch: operation('Tickets', 'Change category, priority or subject', '', { 200: jsonResponse('Updated', dataOf(ref('Ticket'))), 404: errorRef('NotFound') },
          { parameters: [idParam('Ticket id')], requestBody: jsonBody({ type: 'object', properties: { categoryId: { type: ['string', 'null'] }, priority: { type: 'string', enum: ['LOW', 'NORMAL', 'HIGH', 'URGENT'] }, subject: { type: 'string', maxLength: 200 } } }, { priority: 'HIGH' }) })
      },
      '/api/v1/tickets/{id}/close': {
        post: operation('Tickets', 'Close a ticket', 'Resolves the ticket. Unless `sendRating` is false, the customer gets the rating request configured in Ticket settings.',
          { 200: jsonResponse('Closed', dataOf(ref('Ticket'))), 404: errorRef('NotFound') },
          { parameters: [idParam('Ticket id')], requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { description: { type: 'string', maxLength: 2000, description: 'How it was solved' }, categoryId: UUID, sendRating: { type: 'boolean', default: true } } } } } } })
      },
      '/api/v1/tickets/{id}/reopen': {
        post: operation('Tickets', 'Reopen a ticket', '', { 200: jsonResponse('Reopened', dataOf(ref('Ticket'))), 404: errorRef('NotFound') }, { parameters: [idParam('Ticket id')] })
      },
      '/api/v1/tickets/{id}/assign': {
        post: operation('Tickets', 'Assign a ticket', 'Gives the ticket to a team member (`assignedToId`), or to nobody (null).',
          { 200: jsonResponse('Assigned', dataOf(ref('Ticket'))), 404: errorRef('NotFound') },
          { parameters: [idParam('Ticket id')], requestBody: jsonBody({ type: 'object', properties: { assignedToId: { type: ['string', 'null'] } } }, { assignedToId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' }) })
      },

      // ── Webhooks ─────────────────────────────────────────────────────────────────────────────────
      '/api/v1/webhooks': {
        get: operation('Webhooks', 'List webhook endpoints', 'The signed-webhook endpoints of the account, with their health. The secret is never returned here.',
          { 200: jsonResponse('Endpoints', dataOf({ type: 'array', items: ref('WebhookEndpoint') })) }),
        post: operation('Webhooks', 'Register a webhook endpoint',
          'Adds an HTTPS endpoint that receives the chosen events (`["*"]` = all, the default). The answer carries the signing `secret` **once**: store it to verify `X-Wakeel-Signature`. Up to 10 endpoints per account; a URL already registered answers 409 with the existing endpoint\'s id (rotate its secret or delete it).',
          {
            201: jsonResponse('Registered', dataOf(ref('WebhookEndpointWithSecret'))),
            409: jsonResponse('This URL is already registered', { type: 'object', properties: { error: ref('ErrorBody'), data: { type: 'object', properties: { id: OBJECT_ID } } } }, { error: { message: 'This URL is already registered. Change or delete the existing endpoint, or rotate its secret.', code: 'ENDPOINT_EXISTS' }, data: { id: '674a1f2c3d4e5f6789012345' } })
          },
          {
            requestBody: jsonBody({
              type: 'object', required: ['url'],
              properties: {
                url: { type: 'string', format: 'uri', maxLength: 2000, description: 'https only, on a public address' },
                events: { type: 'array', items: { type: 'string', enum: ['*', ...WEBHOOK_EVENTS] }, default: ['*'] },
                description: { type: 'string', maxLength: 200 },
                enabled: { type: 'boolean', default: true }
              }
            }, { url: 'https://agent.example.com/hooks/wakeel', events: ['message.received', 'conversation.assigned', 'conversation.closed', 'conversation.reopened'], description: 'AI agent' })
          })
      },
      '/api/v1/webhooks/{id}': {
        get: operation('Webhooks', 'One webhook endpoint', '', { 200: jsonResponse('Endpoint', dataOf(ref('WebhookEndpoint'))), 404: errorRef('NotFound') }, { parameters: [webhookIdParam] }),
        patch: operation('Webhooks', 'Change, turn off or turn on an endpoint',
          'Any of `url`, `events`, `description`, `enabled`. `enabled: true` turns back on an endpoint that was disabled (by you or after failing for over 24 hours) and clears its failures.',
          { 200: jsonResponse('Updated', dataOf(ref('WebhookEndpoint'))), 404: errorRef('NotFound'), 409: errorRef('Conflict') },
          { parameters: [webhookIdParam], requestBody: jsonBody({ type: 'object', properties: { url: { type: 'string', format: 'uri' }, events: { type: 'array', items: { type: 'string', enum: ['*', ...WEBHOOK_EVENTS] } }, description: { type: 'string', maxLength: 200 }, enabled: { type: 'boolean' } } }, { enabled: true }) }),
        delete: operation('Webhooks', 'Delete an endpoint', 'Removes the endpoint and its delivery log. Deliveries still waiting are dropped.',
          { 200: jsonResponse('Deleted', dataOf({ type: 'object', properties: { id: OBJECT_ID, deleted: { type: 'boolean', const: true } } })), 404: errorRef('NotFound') }, { parameters: [webhookIdParam] })
      },
      '/api/v1/webhooks/{id}/rotate-secret': {
        post: operation('Webhooks', 'Rotate the signing secret',
          'Returns a new `secret` (shown once). For the next 24 hours requests carry two `v1` signatures, with the new and the previous secret, so you can switch without missing events.',
          { 200: jsonResponse('New secret', dataOf({ allOf: [ref('WebhookEndpointWithSecret'), { type: 'object', properties: { previousSecretExpiresAt: DATE } }] })), 404: errorRef('NotFound') }, { parameters: [webhookIdParam] })
      },
      '/api/v1/webhooks/{id}/test': {
        post: operation('Webhooks', 'Send a test event',
          'Sends a `webhook.test` event to the endpoint now, once (also when it is disabled, to check it before turning it back on), and returns what it answered.',
          { 200: jsonResponse('What the endpoint answered', dataOf(ref('WebhookSendResult'))), 404: errorRef('NotFound') }, { parameters: [webhookIdParam] })
      },
      '/api/v1/webhooks/{id}/deliveries': {
        get: operation('Webhooks', 'Delivery log of an endpoint', 'Deliveries of the last 30 days, newest first, with their attempts and the event sent.',
          { 200: jsonResponse('Deliveries', dataOf({ type: 'array', items: ref('WebhookDelivery') }, { meta: ref('Pagination') })), 404: errorRef('NotFound') },
          {
            parameters: [
              webhookIdParam,
              { name: 'status', in: 'query', schema: { type: 'string' }, description: 'One or more of PENDING, RETRYING, SUCCEEDED, FAILED separated by commas', example: 'FAILED' },
              page(), limit(20, 100)
            ]
          })
      },
      '/api/v1/webhooks/{id}/deliveries/{deliveryId}/resend': {
        post: operation('Webhooks', 'Send a delivery again', 'Sends the same event again now, once, with the same `X-Wakeel-Delivery`. 409 when the endpoint is disabled.',
          { 200: jsonResponse('What the endpoint answered', dataOf(ref('WebhookSendResult'))), 404: errorRef('NotFound'), 409: errorRef('Conflict') },
          { parameters: [webhookIdParam, { name: 'deliveryId', in: 'path', required: true, schema: { type: 'string', example: 'dlv_0a1b2c3d4e5f60718293a4b5' }, description: '`id` of an item of the delivery log (the X-Wakeel-Delivery header)' }] })
      }
    },

    // ── Webhooks: what Wakeel sends to your server ───────────────────────────────────────────────────
    webhooks: {
      'message.received': signedEvent('message.received', 'A customer sent a message (any channel)',
        'Sent for every customer message on every channel: WhatsApp Meta Cloud and QR numbers, Instagram, Messenger, TikTok and the website widget. `data.channel.type` says which. `thread_id` is null for QR numbers (no Live Chat conversation): reply with POST /api/v1/message/send. `assignee` is the person who has the conversation now (null = nobody: a bot may answer). `media_url` (images, files, voice notes) is fetched with your API key.',
        'MessageReceivedData', {
          thread_id: '674a1f2c3d4e5f6789012345',
          ticket_id: '9b2f4c6e-1a3d-4e5f-8a7b-6c5d4e3f2a1b',
          channel: { id: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e', type: 'whatsapp', name: 'Support line' },
          contact: { address: '966500000000', phone: '966500000000', name: 'Sara' },
          message: { id: '674a1f2c3d4e5f6789012399', external_id: 'wamid.HBgMOTY2NTAwMDAwMDAwFQIAEhggNzY4QUFCQzAwMDAwMDAwMAA=', type: 'text', text: 'When does my order arrive?', media_url: null, mime_type: null, interactive_id: null, location: null, timestamp: '2026-11-30T09:30:00.000Z' },
          assignee: null,
          flow_handled: false
        }),
      'message.sent': signedEvent('message.sent', 'A message went to the customer (any channel)',
        'A message saved in a Live Chat conversation and sent to the customer: a person\'s reply (`sent_by: agent`, `agent` is who; null for the account owner), a reply sent with an API key, such as a partner\'s bot (`sent_by: api`), or a flow step, an automatic reply, the rating request (`sent_by: bot`). Team notes and messages that failed are not sent. For an **API channel** this is how the reply reaches your product: show `message` to `contact.user_id`. `options` are buttons the customer may tap: send the chosen one back with `interactive_id`.',
        'MessageSentData', {
          thread_id: '674a1f2c3d4e5f6789012345',
          ticket_id: '9b2f4c6e-1a3d-4e5f-8a7b-6c5d4e3f2a1b',
          channel: { id: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e', type: 'api', name: 'Mobile app' },
          contact: { address: 'api:12345', phone: null, name: 'Sara Ahmed', user_id: '12345' },
          message: { id: '674a1f2c3d4e5f67890123a0', external_id: 'api.5d2e8a1f0c3b4e67', type: 'text', text: 'Sorry about that, we are fixing it now', options: null, link: null, media_url: null, mime_type: null, location: null, sent_by: 'agent', agent: { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', name: 'Ahmed' }, timestamp: '2026-12-07T09:32:10.000Z' }
        }),
      'message.status': signedEvent('message.status', 'A sent message was sent, delivered, read or failed',
        'For messages sent from a WhatsApp **Meta Cloud** number: from Live Chat, the API, campaigns and automatic replies. `message.external_id` is the `metaMessageId` the API answered when you sent it; `message.id` and `thread_id` are set when the message is in a Live Chat conversation (null for an API send or a campaign). Every status Meta reports is passed on, so one can repeat or arrive after a later one: keep the furthest (sent → delivered → read; failed ends it). `error` is Meta\'s reason for a failed message. Other channels do not report delivery. Campaigns send one event per status per recipient: subscribe only if you use it.',
        'MessageStatusData', {
          thread_id: '674a1f2c3d4e5f6789012345',
          ticket_id: '9b2f4c6e-1a3d-4e5f-8a7b-6c5d4e3f2a1b',
          channel: { id: '2d0b5d6e-7f3c-4a2b-9c1e-8f4a6b7c8d9e', type: 'whatsapp', name: 'Support line' },
          contact: { address: '966500000000', phone: '966500000000', name: 'Sara' },
          message: { id: '674a1f2c3d4e5f6789012388', external_id: 'wamid.HBgMOTY2NTAwMDAwMDAwFQIAERgSNzY4QUFCQzAwMDAwMDAwMAA=', status: 'read', error: null, timestamp: '2026-11-30T09:31:05.000Z' }
        }),
      'conversation.opened': signedEvent('conversation.opened', 'A ticket was opened on the conversation',
        '`opened_by`: `customer` (their message opened it), `agent` (a person in the dashboard), `flow` (a flow handed the conversation to the team) or `api`. Sent before `conversation.assigned` when the team\'s routing gives it to someone at once. A ticket the customer reopens by writing again soon after a close sends `conversation.reopened` instead.',
        'ConversationEventData', conversationExample({ assignee: null, opened_by: 'customer' })),
      'conversation.assigned': signedEvent('conversation.assigned', 'A person (or a team) has the conversation now',
        'A human took over: the team\'s routing gave it to someone (`via: routing`), it was assigned by hand (`manual`) or with the API (`api`), an agent took it (`self`, or `open` / `reply` when opening or answering it), or a flow handed it over (`flow`). When a flow hands it to a team and nobody could take it yet, `assignee` is null and `team` is set. A bot should stop answering until `conversation.unassigned` or `conversation.closed`.',
        'ConversationEventData', conversationExample({ via: 'routing' })),
      'conversation.unassigned': signedEvent('conversation.unassigned', 'The person was removed from the conversation',
        'Sent when the conversation\'s ticket is left with nobody (`assignee` is null). `previous_assignee` is who had it.',
        'ConversationEventData', conversationExample({ assignee: null, previous_assignee: { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', name: 'Ahmed' }, via: 'manual' })),
      'conversation.closed': signedEvent('conversation.closed', 'The conversation\'s ticket was closed',
        '`closed_by`: `agent` (a person in the dashboard), `api`, `auto` (the customer stayed silent for the time set in Ticket settings) or `system`. `resolution` is what the person wrote when closing, if anything.',
        'ConversationEventData', conversationExample({ ticket: { id: '9b2f4c6e-1a3d-4e5f-8a7b-6c5d4e3f2a1b', number: '#TK-0042', status: 'closed', subject: 'Late delivery' }, closed_by: 'agent', resolution: 'Order resent' })),
      'conversation.reopened': signedEvent('conversation.reopened', 'The conversation\'s ticket was reopened',
        '`reopened_by`: `customer` (they wrote again soon after the close), `agent`, `api` or `system`. `assignee` is who has it now (the person who handled it before stays, unless deactivated).',
        'ConversationEventData', conversationExample({ reopened_by: 'customer' })),
      'conversation.rated': signedEvent('conversation.rated', 'The customer rated the closed ticket',
        'The customer answered Wakeel\'s rating request after the ticket was closed (a button or a number). `rating` is 1 to 5. Their answer is not sent as `message.received`.',
        'ConversationEventData', conversationExample({ ticket: { id: '9b2f4c6e-1a3d-4e5f-8a7b-6c5d4e3f2a1b', number: '#TK-0042', status: 'closed', subject: 'Late delivery' }, rating: 5 })),
      'conversation.summarized': signedEvent('conversation.summarized', 'The AI summary of a closed ticket is ready',
        'Written by Wakeel\'s AI from the conversation a few seconds after `conversation.closed`, for accounts that use AI. Not sent when no summary could be made.',
        'ConversationEventData', conversationExample({ ticket: { id: '9b2f4c6e-1a3d-4e5f-8a7b-6c5d4e3f2a1b', number: '#TK-0042', status: 'closed', subject: 'Late delivery' }, summary: 'The customer asked about a late order; the team resent it and shared the tracking link.' })),
      'payment.paid': signedEvent('payment.paid', 'A payment link was paid',
        'A payment link sent from a Live Chat conversation was paid in full. Wakeel only sends it after asking the business\'s own gateway (Moyasar or Tap) by the invoice id and checking that the amount and the currency match the link: a notification alone never makes a link paid. Sent once per link. `payment.reference` is the order number the team typed when sending the link (null if none): use it to mark the order paid in your shop. `payment.live` is false for links made with a test key (`sk_test_`).',
        'PaymentEventData', paymentExample({ status: 'paid', paid_at: '2026-11-30T09:42:10.000Z' })),
      'payment.expired': signedEvent('payment.expired', 'A payment link ran out unpaid',
        'The link\'s time ran out and the gateway shows no payment. The customer can no longer pay it: release a reserved order or send a new link.',
        'PaymentEventData', paymentExample({ status: 'expired' })),
      'payment.canceled': signedEvent('payment.canceled', 'A payment link was withdrawn',
        'A team member canceled the unpaid link from the conversation; it was canceled at the gateway too.',
        'PaymentEventData', paymentExample({ status: 'canceled' })),
      'webhook.test': signedEvent('webhook.test', 'Test event', 'Sent by "Send test" on Developer Tools or POST /api/v1/webhooks/{id}/test. Answer 2xx.',
        null, { endpoint_id: '674a1f2c3d4e5f6789012345', message: 'This is a test event from Wakeel. Answer with any 2xx status to confirm it arrived.' }),
    },

    components: {
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', description: 'An API key from the API Keys page (`sk_…`), or a dashboard login token' }
      },
      responses: {
        BadRequest: jsonResponse('A field is missing or invalid, or the action is not possible', ref('Error'), { error: '"phone" is required' }),
        Unauthorized: jsonResponse('Missing or invalid API key', ref('Error'), { error: 'Unauthorized: Invalid API Key' }),
        Forbidden: jsonResponse('Account disabled, feature not in the plan, or a number that is not yours', ref('Error'), { error: { code: 'CHANNEL_NOT_ALLOWED', message: 'You do not have access to this number' } }),
        NotFound: jsonResponse('Not found', ref('Error'), { error: { message: 'Not found' } }),
        Conflict: jsonResponse('Not possible in the current state', ref('Error'), { error: { message: 'This endpoint is disabled. Turn it back on first.', code: 'ENDPOINT_DISABLED' } }),
        QuotaExceeded: jsonResponse('The plan\'s monthly message limit is reached', ref('Error'), { error: { message: 'Monthly message limit reached. Please upgrade your plan.' } }),
        RateLimited: {
          description: 'Too many requests to this recipient; retry after the seconds in Retry-After',
          headers: {
            'X-RateLimit-Limit': { schema: { type: 'integer' }, description: 'Requests allowed in the window' },
            'X-RateLimit-Remaining': { schema: { type: 'integer' } },
            'X-RateLimit-Reset': { schema: { type: 'string', format: 'date-time' } },
            'Retry-After': { schema: { type: 'integer' }, description: 'Seconds' }
          },
          content: { 'application/json': { schema: ref('Error'), example: { error: 'Too Many Requests', message: 'Too many messages to this phone number. Limit: 30 per minute.' } } }
        }
      },
      schemas: {
        Ok: { type: 'object', properties: { success: { type: 'boolean', const: true }, message: { type: 'string' } }, required: ['success'] },
        ErrorBody: { type: 'object', properties: { message: { type: 'string' }, code: { type: 'string', description: 'Present for some failures, e.g. REPLY_WINDOW_CLOSED, CHANNEL_NOT_ALLOWED, INSUFFICIENT_BALANCE' } }, required: ['message'] },
        Error: {
          type: 'object',
          description: 'Either `{ "error": { "message", "code"? } }` or, for field validation, `{ "error": "message" }`',
          properties: { error: { oneOf: [ref('ErrorBody'), { type: 'string' }] }, message: { type: 'string' } },
          required: ['error']
        },
        Pagination: { type: 'object', properties: { total: { type: 'integer' }, page: { type: 'integer' }, pages: { type: 'integer' } } },
        PageMeta: { type: 'object', properties: { total: { type: 'integer' }, page: { type: 'integer' }, totalPages: { type: 'integer' } } },
        Channel: {
          type: 'object',
          properties: {
            id: UUID,
            providerType: { type: 'string', enum: ['BAILEYS', 'META_CLOUD', 'WEBCHAT', 'MESSENGER', 'INSTAGRAM', 'TIKTOK', 'API'], description: 'BAILEYS = QR-connected number, META_CLOUD = Meta Cloud API number' },
            name: { type: ['string', 'null'], example: 'Support line' },
            phoneNumber: { type: ['string', 'null'], example: '966500000000' },
            displayPhoneNumber: { type: ['string', 'null'], example: '+966 50 000 0000' },
            status: { type: 'string', example: 'CONNECTED' },
            isCoexistence: { type: 'boolean', description: 'A Meta number that also keeps working in the WhatsApp Business app' },
            createdAt: DATE
          }
        },
        QrNumber: {
          type: 'object',
          description: 'A number linked by QR',
          properties: {
            id: UUID,
            name: { type: 'string', example: 'Sales' },
            phoneNumber: { type: ['string', 'null'], example: '966500000000' },
            status: { type: 'string', enum: ['CONNECTING', 'CONNECTED', 'DISCONNECTED'] },
            error: { type: ['string', 'null'], description: 'ALREADY_LINKED: the phone scanned is already linked on another of your numbers' },
            linkedBy: { type: ['object', 'null'], description: 'The team member who linked it (null = the owner)', properties: { id: UUID, name: { type: ['string', 'null'] } } },
            members: { type: 'array', description: 'Team members whose number it is', items: { type: 'object', properties: { id: UUID, name: { type: 'string' }, isActive: { type: 'boolean' } } } },
            teams: { type: 'array', description: 'Teams that own it', items: { type: 'object', properties: { id: OBJECT_ID, name: { type: 'string' } } } },
            createdAt: DATE
          }
        },
        QrNumberList: {
          type: 'object',
          properties: {
            numbers: { type: 'array', items: ref('QrNumber') },
            limits: { type: ['object', 'null'], properties: { included: { type: ['integer', 'null'] }, extra: { type: 'integer' }, limit: { type: ['integer', 'null'], description: 'null = no limit' }, used: { type: 'integer' }, price: { type: ['number', 'null'], description: 'Monthly price of one more QR number (SAR, before VAT); null = not for sale' } } },
            me: { type: 'object', properties: { canManage: { type: 'boolean' }, canLinkOwn: { type: 'boolean' }, ownNumberId: { type: ['string', 'null'] }, hasOtherNumber: { type: 'boolean' } } }
          }
        },
        MetaChannel: {
          allOf: [ref('Channel'), { type: 'object', properties: { metaPhoneNumberId: { type: 'string', example: '106540352242922' }, metaWabaId: { type: 'string', example: '102290129340398' }, autoCreateTickets: { type: 'boolean' } } }]
        },
        Thread: {
          type: 'object',
          description: 'A conversation with one customer on one channel',
          properties: {
            id: OBJECT_ID,
            channelId: UUID,
            contactPhone: { type: 'string', example: '966500000000' },
            contactName: { type: ['string', 'null'], example: 'Sara' },
            lastMessageAt: DATE,
            lastInboundAt: { ...DATE, description: 'The customer\'s last message' },
            unreadCount: { type: 'integer' },
            tagIds: { type: 'array', items: { type: 'string' } },
            stageId: { type: ['string', 'null'] },
            crmClientId: { type: ['string', 'null'], description: 'The customer\'s id in your CRM' },
            channel: { type: 'object', properties: { id: UUID, phoneNumber: { type: ['string', 'null'] }, displayPhoneNumber: { type: ['string', 'null'] }, name: { type: ['string', 'null'] }, providerType: { type: 'string' } } }
          }
        },
        Message: {
          type: 'object',
          properties: {
            id: OBJECT_ID,
            threadId: OBJECT_ID,
            direction: { type: 'string', enum: ['INBOUND', 'OUTBOUND'] },
            type: { type: 'string', example: 'TEXT', description: 'TEXT, IMAGE, DOCUMENT, AUDIO, VIDEO, TEMPLATE, INTERACTIVE, INTERNAL_NOTE, …' },
            content: { type: ['string', 'null'] },
            hasMedia: { type: 'boolean' },
            mediaUrl: { type: ['string', 'null'] },
            mediaMime: { type: ['string', 'null'] },
            status: { type: ['string', 'null'], description: 'SENT, DELIVERED, READ or FAILED for outbound messages' },
            metaMessageId: { type: ['string', 'null'], description: 'Meta\'s wamid' },
            ticketId: { type: ['string', 'null'] },
            isInternal: { type: 'boolean', description: 'A team note the customer did not receive' },
            isAutomated: { type: 'boolean', description: 'Sent by a bot, flow or campaign' },
            source: { type: ['string', 'null'], example: 'CAMPAIGN' },
            createdAt: DATE
          }
        },
        Contact: {
          type: 'object',
          properties: { id: UUID, name: { type: 'string' }, phone: { type: 'string' }, email: { type: ['string', 'null'] }, groupId: { type: ['string', 'null'] }, metadata: { type: ['object', 'null'], additionalProperties: true }, createdAt: DATE, updatedAt: DATE }
        },
        ContactGroup: {
          type: 'object',
          properties: { id: UUID, name: { type: 'string' }, description: { type: ['string', 'null'] }, createdAt: DATE, _count: { type: 'object', properties: { contacts: { type: 'integer' } } } }
        },
        Template: {
          type: 'object',
          properties: { id: UUID, name: { type: 'string' }, content: { type: 'string', example: 'Hello {{name}}, your order {{order}} is ready.' }, mediaPath: { type: ['string', 'null'] }, mediaMime: { type: ['string', 'null'] }, createdAt: DATE }
        },
        Ticket: {
          type: 'object',
          properties: {
            id: UUID,
            ticketNumber: { type: 'string', example: 'T-1042' },
            status: { type: 'string', enum: ['OPEN', 'PENDING', 'RESOLVED', 'CLOSED'] },
            priority: { type: 'string', enum: ['LOW', 'NORMAL', 'HIGH', 'URGENT'] },
            channelId: UUID,
            threadId: OBJECT_ID,
            assignedToId: { type: ['string', 'null'] },
            subject: { type: ['string', 'null'] },
            categoryId: { type: ['string', 'null'] },
            rating: { type: ['integer', 'null'], minimum: 1, maximum: 5 },
            summary: { type: ['string', 'null'], description: 'AI summary of the conversation, when enabled' },
            crmTicketId: { type: ['string', 'null'] },
            crmClientId: { type: ['string', 'null'] },
            resolvedAt: { ...DATE, type: ['string', 'null'] },
            firstResponseAt: { ...DATE, type: ['string', 'null'] },
            createdAt: DATE,
            updatedAt: DATE,
            channel: { type: ['object', 'null'], properties: { id: UUID, phoneNumber: { type: ['string', 'null'] }, displayPhoneNumber: { type: ['string', 'null'] }, name: { type: ['string', 'null'] } } },
            assignee: { type: ['object', 'null'], properties: { id: UUID, name: { type: 'string' }, email: { type: 'string' } } },
            category: { type: ['object', 'null'], properties: { id: UUID, name: { type: 'string' } } },
            contact: { type: ['object', 'null'], description: 'In list responses: the customer of the conversation', properties: { name: { type: ['string', 'null'] }, phone: { type: 'string' } } }
          }
        },
        WebhookEndpoint: {
          type: 'object',
          properties: {
            id: OBJECT_ID,
            url: { type: 'string', format: 'uri', example: 'https://agent.example.com/hooks/wakeel' },
            description: { type: 'string' },
            events: { type: 'array', items: { type: 'string', enum: ['*', ...WEBHOOK_EVENTS] }, example: ['*'] },
            enabled: { type: 'boolean' },
            secretHint: { type: ['string', 'null'], example: 'wsec_…x9Qa', description: 'Start and end of the secret, to recognise it' },
            disabledAt: { ...DATE, type: ['string', 'null'] },
            disabledReason: { type: ['string', 'null'], description: 'Turned off by the account, or why Wakeel disabled it' },
            failureCount: { type: 'integer', description: 'Failed attempts in a row since the last success' },
            failingSince: { ...DATE, type: ['string', 'null'] },
            lastSuccessAt: { ...DATE, type: ['string', 'null'] },
            lastFailureAt: { ...DATE, type: ['string', 'null'] },
            lastError: { type: ['string', 'null'], example: 'HTTP 502' },
            createdVia: { type: 'string', enum: ['DASHBOARD', 'API'] },
            createdAt: DATE,
            updatedAt: DATE
          }
        },
        WebhookEndpointWithSecret: {
          allOf: [ref('WebhookEndpoint'), { type: 'object', required: ['secret'], properties: { secret: { type: 'string', example: 'wsec_…', description: 'Signing secret, shown only in this answer' } } }]
        },
        WebhookDelivery: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'dlv_0a1b2c3d4e5f60718293a4b5', description: 'The X-Wakeel-Delivery header' },
            eventId: { type: 'string', example: 'evt_5f1c2e9a7b3d4c6e8f0a1b2c' },
            eventType: { type: 'string', example: 'message.received' },
            status: { type: 'string', enum: ['PENDING', 'RETRYING', 'SUCCEEDED', 'FAILED'] },
            attempts: { type: 'integer' },
            lastStatusCode: { type: ['integer', 'null'], description: 'null: no HTTP answer (timeout, connection refused…)' },
            lastError: { type: ['string', 'null'] },
            lastResponse: { type: ['string', 'null'], description: 'Start of what the endpoint answered' },
            lastDurationMs: { type: ['integer', 'null'] },
            nextAttemptAt: { ...DATE, type: ['string', 'null'] },
            deliveredAt: { ...DATE, type: ['string', 'null'] },
            attemptLog: { type: 'array', items: { type: 'object', properties: { at: DATE, statusCode: { type: ['integer', 'null'] }, error: { type: ['string', 'null'] }, durationMs: { type: ['integer', 'null'] } } } },
            createdAt: DATE,
            payload: ref('WebhookEnvelope')
          }
        },
        WebhookSendResult: {
          type: 'object',
          properties: {
            deliveryId: { type: 'string' },
            ok: { type: 'boolean', description: 'The endpoint answered 2xx' },
            statusCode: { type: ['integer', 'null'] },
            error: { type: ['string', 'null'], example: null },
            durationMs: { type: ['integer', 'null'] },
            response: { type: ['string', 'null'] }
          }
        },
        WebhookEnvelope: {
          type: 'object',
          description: 'Every signed event',
          required: ['id', 'type', 'created_at', 'account_id', 'data'],
          properties: {
            id: { type: 'string', example: 'evt_5f1c2e9a7b3d4c6e8f0a1b2c', description: 'Unique per event (the same event goes to every endpoint that takes it)' },
            type: { type: 'string', enum: [...WEBHOOK_EVENTS, 'webhook.test'] },
            created_at: DATE,
            account_id: { type: 'string', description: 'The Wakeel account, for systems that serve several accounts' },
            data: { type: 'object', additionalProperties: true }
          }
        },
        WebhookChannel: {
          type: 'object',
          properties: {
            id: { type: ['string', 'null'], description: 'Channel id (GET /api/v1/channels)' },
            type: { type: ['string', 'null'], enum: ['whatsapp', 'whatsapp_qr', 'instagram', 'messenger', 'tiktok', 'webchat', 'api', null] },
            name: { type: ['string', 'null'] }
          }
        },
        WebhookContact: {
          type: 'object',
          properties: {
            address: { type: 'string', description: 'The customer on this channel: phone on WhatsApp, `ig:<id>`, `fb:<id>`, `tt:<id>`, `web:<visitor>`, `api:<your user id>`', example: '966500000000' },
            phone: { type: ['string', 'null'], description: 'Phone number when known (WhatsApp, or left on the website widget)' },
            name: { type: ['string', 'null'] },
            user_id: { type: ['string', 'null'], description: 'The customer\'s id in your own system: API channel customers and signed-in website users; null otherwise' }
          }
        },
        WebhookPerson: { type: ['object', 'null'], properties: { id: { type: 'string' }, name: { type: ['string', 'null'] } } },
        MessageStatusData: {
          type: 'object',
          properties: {
            thread_id: { type: ['string', 'null'], description: 'The Live Chat conversation, when the message is in one' },
            ticket_id: { type: ['string', 'null'] },
            channel: ref('WebhookChannel'),
            contact: { ...ref('WebhookContact'), description: 'Who the message was sent to' },
            message: {
              type: 'object',
              properties: {
                id: { type: ['string', 'null'], description: 'The message in Live Chat; null when it is not there (an API send, a campaign)' },
                external_id: { type: 'string', description: 'Meta\'s message id: the metaMessageId the API answered when you sent it' },
                status: { type: 'string', enum: ['sent', 'delivered', 'read', 'failed'] },
                error: { type: ['object', 'null'], properties: { code: { type: ['integer', 'null'] }, title: { type: ['string', 'null'] }, message: { type: ['string', 'null'] } }, description: 'failed: Meta\'s reason' },
                timestamp: DATE
              }
            }
          }
        },
        MessageReceivedData: {
          type: 'object',
          properties: {
            thread_id: { type: ['string', 'null'], description: 'Live Chat conversation; reply with POST /api/v1/chat/threads/{thread_id}/messages. null for QR numbers.' },
            ticket_id: { type: ['string', 'null'] },
            channel: ref('WebhookChannel'),
            contact: ref('WebhookContact'),
            message: {
              type: 'object',
              properties: {
                id: { type: ['string', 'null'], description: 'Wakeel\'s message id' },
                external_id: { type: ['string', 'null'], description: 'The platform\'s id (WhatsApp wamid, Instagram mid…)' },
                type: { type: 'string', example: 'text', description: 'text, image, video, audio, document, sticker, location, interactive, contacts, unsupported' },
                text: { type: ['string', 'null'], description: 'The text, a media caption, or the title of the button / list row chosen' },
                media_url: { type: ['string', 'null'], description: 'Full URL of the file; send your API key (Authorization: Bearer) to download it' },
                mime_type: { type: ['string', 'null'] },
                interactive_id: { type: ['string', 'null'], description: 'Id of the button / list row chosen' },
                location: { type: ['object', 'null'], properties: { latitude: { type: 'number' }, longitude: { type: 'number' }, name: { type: ['string', 'null'] }, address: { type: ['string', 'null'] } } },
                timestamp: DATE
              }
            },
            assignee: { ...ref('WebhookPerson'), description: 'Who has the conversation now; null = nobody' },
            flow_handled: { type: 'boolean', description: 'A Wakeel flow already answered this message' }
          }
        },
        MessageSentData: {
          type: 'object',
          properties: {
            thread_id: { type: 'string', description: 'The Live Chat conversation' },
            ticket_id: { type: ['string', 'null'] },
            channel: ref('WebhookChannel'),
            contact: { ...ref('WebhookContact'), description: 'Who the message went to' },
            message: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Wakeel\'s message id' },
                external_id: { type: ['string', 'null'], description: 'The platform\'s id (WhatsApp wamid…); `api.…` on an API channel' },
                type: { type: 'string', example: 'text', description: 'text, image, video, audio, document, interactive, location, template' },
                text: { type: ['string', 'null'], description: 'The text, a media caption, or the question above buttons' },
                options: { type: ['array', 'null'], items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' } } }, description: 'Buttons the customer may tap (a flow question); send the chosen id back as `interactive_id`' },
                link: { type: ['object', 'null'], properties: { text: { type: ['string', 'null'] }, url: { type: ['string', 'null'] } }, description: 'A button that opens a link' },
                media_url: { type: ['string', 'null'], description: 'Full URL of the file; send your API key (Authorization: Bearer) to download it' },
                mime_type: { type: ['string', 'null'] },
                location: { type: ['object', 'null'], properties: { latitude: { type: 'number' }, longitude: { type: 'number' }, name: { type: ['string', 'null'] }, address: { type: ['string', 'null'] } } },
                sent_by: { type: 'string', enum: ['agent', 'api', 'bot'], description: 'agent = a person wrote it; api = sent with an API key (a partner\'s bot, your own system); bot = a flow, an automatic reply, the AI agent' },
                agent: { ...ref('WebhookPerson'), description: 'The person who wrote it (null for the account owner and for bot messages)' },
                timestamp: DATE
              }
            }
          }
        },
        ApiChannel: {
          type: 'object',
          properties: {
            id: UUID,
            name: { type: 'string', example: 'Mobile app' },
            enabled: { type: 'boolean', description: 'false = switched off in the dashboard: messages are refused (409)' },
            createdAt: DATE
          }
        },
        ApiChannelUser: {
          type: 'object',
          required: ['id'],
          description: 'Who the customer is in your system (see Customers from your own system at the top)',
          properties: {
            id: { type: 'string', maxLength: 128, example: '12345', description: 'The customer\'s id in your system; the same id is the same conversation' },
            name: { type: 'string', maxLength: 80, example: 'Sara Ahmed' },
            email: { type: 'string', example: 'sara@example.com' },
            phone: { type: 'string', example: '966500000000', description: 'With the country code; shown to the team, not verified' },
            attributes: { type: 'object', maxProperties: 20, additionalProperties: { type: ['string', 'number', 'boolean'] }, example: { company: 'Al Ufuq', plan: 'Pro' }, description: 'More details for the team: keys up to 40 letters, digits, spaces, _ or -; values up to 200 characters' }
          }
        },
        ApiChannelMessageIn: {
          type: 'object',
          required: ['user'],
          description: 'Give `text`, `media`, or both',
          properties: {
            user: ref('ApiChannelUser'),
            text: { type: 'string', maxLength: 4096, example: 'My invoice shows the wrong amount' },
            media: { type: 'object', required: ['url', 'type'], properties: { url: { type: 'string', example: 'https://files.example.com/invoice-221.pdf', description: 'https:// link the team can open' }, type: { type: 'string', enum: ['image', 'video', 'audio', 'document'] }, mime_type: { type: 'string', example: 'application/pdf' } } },
            interactive_id: { type: 'string', description: 'The id of a button the customer tapped (from `options` of message.sent)' },
            message_id: { type: 'string', maxLength: 100, example: 'msg-8812', description: 'Your own id of this message: a retry with the same id is taken once' }
          }
        },
        ApiChannelReceived: {
          type: 'object',
          properties: {
            thread_id: { type: ['string', 'null'], description: 'The Live Chat conversation' },
            external_id: { type: 'string' },
            duplicate: { type: 'boolean', description: 'true = this message_id was already taken: nothing new was added' },
            flow_handled: { type: 'boolean', description: 'A Wakeel flow already answered (its reply comes as message.sent)' }
          }
        },
        ApiChannelMessage: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            direction: { type: 'string', enum: ['inbound', 'outbound'] },
            from: { type: 'string', enum: ['customer', 'agent', 'bot'] },
            type: { type: 'string', example: 'text' },
            text: { type: 'string' },
            options: { type: ['array', 'null'], items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' } } } },
            link: { type: ['object', 'null'], properties: { text: { type: 'string' }, url: { type: 'string' } } },
            media_url: { type: ['string', 'null'] },
            mime_type: { type: ['string', 'null'] },
            status: { type: ['string', 'null'], example: 'sent' },
            created_at: DATE
          }
        },
        PaymentEventData: {
          type: 'object',
          properties: {
            payment: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Wakeel\'s id of the payment link' },
                reference: { type: ['string', 'null'], description: 'The order number in your system, typed by the team with the link' },
                status: { type: 'string', enum: ['paid', 'expired', 'canceled'] },
                amount: { type: 'number', description: 'In the currency\'s main unit (249.5 = 249.50 SAR)' },
                amount_minor: { type: 'integer', description: 'In the smallest unit (halalas, fils…)' },
                currency: { type: 'string', example: 'SAR' },
                description: { type: 'string', description: 'What the payment is for, as the customer saw it' },
                provider: { type: 'string', enum: ['moyasar', 'tap'] },
                provider_invoice_id: { type: ['string', 'null'], description: 'The invoice id at the gateway, to find it in your Moyasar / Tap dashboard' },
                live: { type: 'boolean', description: 'false = made with a test key: no real money' },
                url: { type: ['string', 'null'], description: 'The payment page the customer got' },
                created_at: DATE,
                expires_at: DATE,
                paid_at: { type: ['string', 'null'], format: 'date-time' },
                sent_by: { type: ['string', 'null'], description: 'Name of the team member who sent the link' }
              }
            },
            thread_id: { type: ['string', 'null'], description: 'The Live Chat conversation the link was sent in' },
            channel: ref('WebhookChannel'),
            contact: ref('WebhookContact')
          }
        },
        ConversationEventData: {
          type: 'object',
          properties: {
            thread_id: { type: 'string' },
            ticket: { type: 'object', properties: { id: UUID, number: { type: ['string', 'null'], example: '#TK-0042' }, status: { type: 'string', enum: ['open', 'pending', 'resolved', 'closed'] }, subject: { type: ['string', 'null'] } } },
            channel: ref('WebhookChannel'),
            contact: ref('WebhookContact'),
            assignee: { ...ref('WebhookPerson'), description: 'Who has it now; null = nobody (or, on conversation.assigned, a team)' },
            team: { type: ['object', 'null'], properties: { id: { type: 'string' }, name: { type: ['string', 'null'] } }, description: 'The team that owns the channel' },
            via: { type: 'string', enum: ['routing', 'manual', 'self', 'open', 'reply', 'flow', 'api'], description: 'conversation.assigned / unassigned: how' },
            previous_assignee: { ...ref('WebhookPerson'), description: 'conversation.unassigned: who had it' },
            closed_by: { type: 'string', enum: ['agent', 'api', 'auto', 'system'], description: 'conversation.closed' },
            resolution: { type: ['string', 'null'], description: 'conversation.closed: what the person wrote when closing' },
            reopened_by: { type: 'string', enum: ['customer', 'agent', 'api', 'system'], description: 'conversation.reopened' },
            opened_by: { type: 'string', enum: ['customer', 'agent', 'flow', 'api'], description: 'conversation.opened' },
            rating: { type: 'integer', minimum: 1, maximum: 5, description: 'conversation.rated' },
            summary: { type: 'string', description: 'conversation.summarized: the AI summary' }
          }
        }
      }
    }
  };
}

module.exports = { buildSpec };
