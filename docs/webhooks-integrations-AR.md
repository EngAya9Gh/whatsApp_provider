<div dir="rtl">

# التكاملات: الـ webhooks وربط الـ CRM

شرح داخلي لفريق Wakeel: كيف يُبلغ Wakeel الأنظمة الخارجية بما يحدث (بوت ذكاء اصطناعي، الـ CRM، متجر)، ومن يستدعي ماذا في الكود عند كل خطوة.

- **صيغ الأحداث وأمثلتها الكاملة** موجودة في التوثيق العام `/api/docs` (المصدر: `src/docs/openapi.js`). هذا الملف لا يكررها.
- **آخر تحديث:** 2026-12-08. عند تغيير أي حدث في الكود، حدّث هذا الملف معه.
- **النسخة المصممة للقراءة:** صفحة «التكاملات في وكيل» في Claude، ضمن سلسلة «مرجع النظام».

**الأسماء في هذا الملف:**
- **Wakeel**: منصتنا.
- **البوت**: نظام ذكاء اصطناعي خارجي، مثل منصة صفوان، يرد على العملاء.
- **الـ CRM**: نظام الـ CRM التابع لنا.

## 1. نوعان من الـ webhook

| | الـ webhook الموقّع (العام) | webhook الـ CRM (القديم) |
|---|---|---|
| لمن | أي نظام خارجي: بوت، CRM، متجر | الـ CRM التابع لنا فقط |
| مكانه في لوحة التحكم | أدوات المطور ← Signed webhooks | أدوات المطور ← تبويب CRM webhook |
| التسجيل بالـ API | `POST /api/v1/webhooks` | لا |
| عدد الروابط | حتى 10 للحساب، ولكل رابط أحداثه | رابط واحد |
| القنوات | كل القنوات | واتساب الرسمي (Meta) فقط |
| الصيغة | صيغة Wakeel موحّدة | صيغة Meta الخام، و`client.sync` و`ticket.sync` و`ticket.rated` |
| التحقق من المرسل | توقيع HMAC بسر لكل رابط | ترويسة ثابتة (توكن) |
| عند الفشل | 7 محاولات خلال 17.5 ساعة، وسجل 30 يوماً | يضيع |
| التوثيق | في `/api/docs` | غير موجود في `/api/docs` (قرار 2026-12-05)، يبقى في صفحة أدوات المطور فقط |
| الكود | `src/modules/webhooks/` | `src/modules/webhook/webhook.service.js` |

يعمل النوعان معاً. إذا كان للحساب رابط في الاثنين، تصل رسالة واتساب الرسمي إلى الاثنين.

## 2. الـ webhook الموقّع

### التسجيل

يسجّل صاحب الحساب الرابط من لوحة التحكم، أو يسجّله نظام خارجي بمفتاح API الحساب. هكذا يعمل زر «ربط» في منصة الشريك.

</div>

```
POST /api/v1/webhooks            { "url": "https://...", "events": [...] }
webhooks.routes → authMiddleware → ownerOnly → requireFeature('API_ACCESS')
→ webhook.endpoints.create()
    validateEndpointUrl()          https وعنوان عام فقط (لا يتصل Wakeel بشبكته الداخلية)
    generateSecret() → secretBox.seal() → WebhookEndpoint (Mongo)
→ الجواب يحمل secret مرة واحدة فقط
```

<div dir="rtl">

### الأحداث

| الحدث | متى يُرسل | من أين في الكود |
|---|---|---|
| `message.received` | كتب العميل رسالة، من أي قناة | `chat.service` ‏`_receive`، وQR من `session.manager` |
| `message.sent` | خرجت رسالة للعميل من محادثة: رد موظف، أو رد بالـ API، أو خطوة flow، أو رد تلقائي | `chat.service` (`sendMessage` وغيرها)، `tickets.service` |
| `message.status` | رسالة مرسلة وصلت، أو قُرئت، أو فشلت (واتساب الرسمي فقط) | `workers/meta.webhook.worker.js` ‏`processStatusUpdate` |
| `conversation.opened` | فُتحت تذكرة جديدة | `tickets.service` ‏`_create` |
| `conversation.assigned` | استلم موظف المحادثة، أو فريق من flow | `tickets.service` ‏(assign, claim, create)، `routing.service`، `flow.engine` |
| `conversation.unassigned` | أُزيل الموظف عن المحادثة | `tickets.service` ‏`assignTicket` |
| `conversation.closed` | أُغلقت التذكرة | `tickets.service` ‏`closeTicket` |
| `conversation.reopened` | أُعيد فتح التذكرة | `tickets.service` ‏`_reopen` |
| `conversation.rated` | قيّم العميل التذكرة المغلقة (1 إلى 5) | `tickets.service` ‏`saveTicketRating` |
| `conversation.summarized` | جهز ملخص الذكاء الاصطناعي بعد الإغلاق بثوانٍ | `tickets.service` ‏`_afterClose` |
| `payment.paid` / `expired` / `canceled` | تغيّرت حالة رابط دفع | `payment.service` ‏`_announce` |
| `webhook.test` | زر «إرسال تجربة» | `webhook.endpoints` ‏`sendTest` |

كل الأحداث تُبنى في `src/modules/webhooks/webhook.events.js`. الدالة `publish()` لا ترمي خطأً أبداً، ولا تبني بيانات الحدث إلا إذا كان هناك رابط مشترك فيه.

### الإرسال

</div>

```
webhookEvents.<event>() → publish()
  endpointsFor()                    الروابط المفعّلة المشتركة بالحدث (أو بـ "*")
  webhook.delivery.enqueue()        WebhookDelivery (PENDING) + مهمة في webhook-delivery-queue
webhook.delivery (العامل في whatsapp-worker) → send()
  signatureHeader()                 HMAC-SHA256(secret, t + "." + body)
  POST <url>                        مهلة 10 ثوانٍ
  X-Wakeel-Event, X-Wakeel-Delivery, X-Wakeel-Signature
```

<div dir="rtl">

- **ردّ 2xx:** يُسجَّل الإرسال ناجحاً.
- **غير ذلك:** يُعاد الإرسال بعد دقيقة، ثم 5 دقائق، ثم 30 دقيقة، ثم ساعتين، ثم 5 ساعات، ثم 10 ساعات.
- **التعطيل:** يتعطّل الرابط إذا فشل 20 مرة متتالية واستمر فشله أكثر من 24 ساعة، وتظهر رسالة في لوحة التحكم.

### كيف يرد النظام الخارجي

| يريد | يستدعي |
|---|---|
| الرد في المحادثة | `POST /api/v1/chat/threads/{thread_id}/messages` |
| الرد على رقم QR (لا يوجد `thread_id`) | `POST /api/v1/message/send` |
| تحويل المحادثة لموظف | `POST /api/v1/tickets/{id}/assign` |
| إغلاق أو إعادة فتح | `POST /api/v1/tickets/{id}/close` و`/reopen` |

## 3. webhook الـ CRM القديم

يُضبط في أدوات المطور ← تبويب CRM webhook. الحقول: رابط الـ webhook، وترويسة اختيارية، ورابط الـ CRM مع توكنه.

| ما يرسله | من أين في الكود |
|---|---|
| رسائل واتساب الرسمي الواردة بصيغة Meta | `meta.webhook.worker` ← `dispatchIncomingMessage` |
| حالات الرسائل بصيغة Meta | `meta.webhook.worker` ← `dispatchDeliveryStatus` |
| `client.sync` (عميل جديد) | `campaign.worker` و`whatsapp.service` و`session.manager` ← `dispatchClientSync` |
| `ticket.sync` (فتح، إعادة فتح، إغلاق مع الملخص) | `tickets.service` ‏`_crmSync` ← `syncCrmTicket` |
| `ticket.rated` | `tickets.service` ‏`saveTicketRating` ← `sendTicketRated` |

**مزامنة العميل** ليست webhook. يرسل Wakeel إلى الـ CRM الطلب التالي، وينتظر الجواب `{ client_id }` ليحفظه على المحادثة:

</div>

```
POST <CRM Base URL>/api/v1/integrations/provider/sync-contact
```

<div dir="rtl">

مكانه في الكود: `chat.service` ← `syncCrmContact`. وكذلك يحفظ Wakeel رقم تذكرة الـ CRM من جواب `ticket.sync` في الحقل `crmTicketId`.

## 4. مثال: بوت وCRM على نفس المحادثة

### الإعداد (مرة واحدة)

- صاحب الحساب يطفئ ردود Wakeel الآلية على الرقم: الـ flows، والرد التلقائي، ووكيل الذكاء الاصطناعي.
- يجعل توزيع المحادثات على الفريق يدوياً، وإلا يسند Wakeel المحادثة لموظف من أول رسالة فيسكت البوت فوراً.
- كل نظام يسجّل رابطه بـ `POST /api/v1/webhooks`، ويأخذ سره الخاص:

</div>

```
البوت:  message.received, conversation.assigned, conversation.unassigned,
        conversation.closed, conversation.reopened
الـ CRM: message.received, message.sent, message.status, conversation.opened,
        conversation.assigned, conversation.closed, conversation.reopened,
        conversation.rated, conversation.summarized
```

<div dir="rtl">

مزامنة العميل تبقى كما هي (القسم 3).

### الخطوة 1: المريضة تكتب لأول مرة «أريد موعداً»

</div>

```
Meta → POST /api/v1/meta/webhook → meta.controller (يتحقق من توقيع Meta) → metaWebhookQueue
meta.webhook.worker → chatService.handleIncomingMessage → receiveMessage()   قفل + منع التكرار
→ _receive()
    webhookService.syncCrmContact()              API الـ CRM: sync-contact
    ticketsService.autoCreateTicketIfNeeded() → _create()
        webhookEvents.conversationOpened(by: customer)
    ChatMessage.create()
    socketService.emitToTenant('new_chat_message')   تظهر في المحادثات المباشرة
    webhookEvents.messageReceived()
```

<div dir="rtl">

- **الـ CRM:** يصله `conversation.opened`، فينشئ تذكرة عنده مربوطة بـ `data.ticket.id`. ويصله `message.received`، فيضيف الرسالة إلى سجل المريضة.
- **البوت:** يصله `message.received`. قيمة `data.assignee` فارغة، أي لا يوجد موظف، فيرد.

### الخطوة 2: البوت يرد، وMeta تبلّغ بالحالة

</div>

```
البوت: POST /api/v1/chat/threads/{thread_id}/messages   { "content": "..." }
chatController.sendMessage → chatService.sendMessage()
    Meta Graph API → ChatMessage (OUTBOUND, source: API)
    webhookEvents.messageSent(sent_by: api)

Meta → POST /api/v1/meta/webhook → processStatusUpdate()
    webhookEvents.messageStatus(status: delivered)   ثم (status: read)
```

<div dir="rtl">

- **الـ CRM:** يصله `message.sent` بقيمة `sent_by: "api"` فيعرف أن الرد من البوت لا من موظف، ثم `message.status` فيحدّث حالة الرسالة: وصلت، ثم قُرئت.
- **البوت:** لا يصله شيء.
- رد البوت بالمفتاح لا يسند التذكرة لأحد، لأنه لا يوجد موظف خلف الطلب.

### الخطوة 3: المريضة تطلب التحدث مع الطبيب

</div>

```
(نفس الخطوة 1) → messageReceived → البوت
البوت: POST /api/v1/tickets/{ticket_id}/assign   { "assignedToId": "<id الموظف>" }
ticketsService.assignTicket() → webhookEvents.conversationAssigned(via: api)
```

<div dir="rtl">

- **البوت:** يصله `conversation.assigned` فيتوقف عن الرد.
- **الـ CRM:** يكتب على التذكرة اسم الموظف المسؤول.
- بديل: لا يسند البوت لأحد، وأول موظف يفتح المحادثة يأخذها. عندها يستدعي Wakeel ‏`claimTicket(via: OPEN)` ويرسل نفس الحدث.

### الخطوة 4: الموظف يرد ثم يغلق

</div>

```
رد الموظف من المحادثات المباشرة → chatService.sendMessage() → messageSent()
POST /api/v1/tickets/{id}/close → ticketsService.closeTicket()
    _sendRatingRequest()                          طلب تقييم للمريضة
    webhookEvents.conversationClosed(by: agent)
    _afterClose()   بعد ثوانٍ
        aiService.summarizeTicket() → webhookEvents.conversationSummarized()
```

<div dir="rtl">

- **البوت:** يصله `conversation.closed` فيعود للرد على هذه المريضة.
- **الـ CRM:** يصله رد الموظف، ثم إغلاق التذكرة، ثم الملخص بعد ثوانٍ.

### الخطوة 5: المريضة تقيّم بخمس نجوم

</div>

```
_receive() → ticketsService.saveTicketRating() → webhookEvents.conversationRated(rating: 5)
```

<div dir="rtl">

- **الـ CRM:** يحفظ التقييم.
- **البوت:** لا يصله شيء. التقييم لا يُرسل كـ `message.received`، فلا يرد البوت على «5» كأنها رسالة.

### الخطوة 6: المريضة تكتب مرة أخرى بعد فترة قصيرة

</div>

```
_receive() → autoCreateTicketIfNeeded() → _reopen(byCustomer)
    webhookEvents.conversationReopened(by: customer)
    webhookEvents.messageReceived()
```

<div dir="rtl">

إذا كانت التذكرة قد أُغلقت منذ وقت قصير ولم تُقيَّم، تُعاد فتحها. وإلا تُفتح تذكرة جديدة ويصل `conversation.opened`.

## 5. نقل الـ CRM إلى الـ webhook الموقّع

**جانب Wakeel جاهز** (2026-12-05). كل ما كان يصل للـ CRM من القديم له حدث مقابل:

| القديم | الجديد |
|---|---|
| رسالة واردة بصيغة Meta | `message.received`، ومن كل القنوات |
| حالة رسالة بصيغة Meta | `message.status` |
| `ticket.sync` ‏(open) | `conversation.opened` |
| `ticket.sync` (إعادة فتح) | `conversation.reopened` |
| `ticket.sync` ‏(closed) مع الملخص | `conversation.closed`، ثم `conversation.summarized` |
| `ticket.rated` | `conversation.rated` |
| `client.sync` و sync-contact | يبقى كما هو، لأنه طلب ينتظر جواب الـ CRM |
| لم يكن موجوداً | `message.sent`، `conversation.assigned` / `unassigned` |

**المطلوب من فريق الـ CRM:**
1. تسجيل رابط بالأحداث المذكورة في القسم 4.
2. التحقق من التوقيع (أمثلة جاهزة بـ Node وPHP وPython في `/api/docs`).
3. قراءة الصيغة الجديدة.
4. ربط سجلاتهم بأرقام Wakeel: `thread_id` و`ticket.id`، بدل إرجاع أرقامهم في الجواب. الـ webhook الموقّع لا يقرأ جواب المستقبِل.

بعدها نخفي تبويب webhook الـ CRM القديم.

## 6. ملاحظات

- `message.status` كثير: رسائل الحملات تولّد حدثاً لكل حالة ولكل مستلم. أي رابط مسجّل على «كل الأحداث» (`*`) يصله أيضاً، والأفضل أن يختار البوت أحداثه.
- `message.sent` يقول من أرسل: `sent_by: "agent"` لموظف (و`agent` اسمه)، و`"api"` لرد أُرسل بمفتاح API مثل البوت، و`"bot"` لأتمتة Wakeel. يعرف وكيل أن الرد بالمفتاح من `source: 'API'` على الرسالة.
- لا يُرسل كـ `message.received`: جواب التقييم (يصل كـ `conversation.rated`)، والرسائل التي يرد عليها وكيل Meta نفسه، ومجموعات QR والحالات (status).
- أرقام QR ليس لها محادثة في Wakeel، فقيمة `thread_id` فارغة، والرد يكون بـ `/api/v1/message/send`.
- الأحداث لا تصل بالترتيب بالضرورة. يُعتمد على `created_at`، ويُتجاهل `X-Wakeel-Delivery` المكرر.

## 7. الاختبار

اختبارات الـ webhooks في `tests/webhooks.test.js`، وتحتاج MongoDB. محلياً نستخدم حاويتي Docker ‏`wakeel-mongo` و`wakeel-redis`، ولا نشغّلها أبداً على قاعدة Atlas.

</div>

```
docker start wakeel-mongo wakeel-redis
TEST_MONGO_URL=mongodb://127.0.0.1:27017 TEST_REDIS_HOST=127.0.0.1 TEST_REDIS_PORT=6390 npm test
docker stop wakeel-mongo wakeel-redis
```

<div dir="rtl">

بعد أي تعديل على `src/docs/openapi.js` يجب تشغيل `npm run openapi:export`، لأن اختبار `tests/openapi.test.js` يتأكد أن `docs/openapi.json` محدّث.

</div>
