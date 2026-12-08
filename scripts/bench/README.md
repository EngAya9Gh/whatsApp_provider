# Load and speed measurements

Three scripts to measure the platform under load, to run against a **local or staging** server with a
test account. Never against production: the fake messages land in real conversations.

Results to read afterwards: the admin page **System health → Platform speed over the last 5 minutes**
(count, p50, p95, max per path). Targets: a customer's message on the agent's screen in under 2 s (p95),
the inbox list in under 300 ms.

## 1. Incoming messages (`inbound-load.js`)

Sends fake WhatsApp messages to the Meta webhook the way Meta does (signed with the app secret), at a
steady rate, from many different customers, and reports how fast the server acknowledged them. With an
admin token it waits for the queue to empty and prints the speed table.

```bash
BASE_URL=http://localhost:3000 \
PHONE_NUMBER_ID=<meta phone_number_id of a test number> \
APP_SECRET=<META_APP_SECRET of that server> \
RATE=50 SECONDS=60 CUSTOMERS=500 \
ADMIN_TOKEN=<token of an admin login> \
node scripts/bench/inbound-load.js
```

`RATE` = messages per second, `CUSTOMERS` = how many different phone numbers they come from (messages of
one customer are handled one at a time, so more customers = more parallel work).

## 2. A big inbox (`seed-inbox.js` + `inbox-explain.js`)

`seed-inbox.js` fills a conversations database with many conversations and messages for one account, shaped
like the real data: a customer is their phone number, with one conversation per business number they write to
(`CHANNELS`, comma-separated, default `CHANNEL_ID`; with several, `SHARED` = 15% of customers write to two),
and in it one request (ticket) after another over the last `DAYS` days (default 90). Requests read like real
support chats (Arabic questions, agents' and the bot's replies, photos, voice notes, read ticks, reply delays).
The same `SEED` gives the same data, so it also serves as sample data to look at or build reports from. It
refuses a database that holds other accounts' conversations (a real one).

Size = `THREADS` conversations × `REQUESTS` requests on average (many customers write once or twice, a few far
more often; exact in total) × `MESSAGES` messages per request:

| Run | Customers | Conversations | Requests | Messages | Disk |
|---|---|---|---|---|---|
| defaults (`THREADS=100000 REQUESTS=1 MESSAGES=5`), the inbox measurement | 100,000 | 100,000 | 100,000 | 500,000 | ~300 MB |
| `THREADS=200 REQUESTS=3 CHANNELS=bench-1,bench-2,bench-3`, sample for reports | 174 | 200 | 600 | 3,000 | ~2 MB |
`inbox-explain.js` then asks MongoDB how it ran the two inbox queries (list newest first, one
conversation's messages): the index it used, how many documents it read to return 50, and the time.
With `--create-indexes` it first creates the indexes of `src/models/mongo`, so you can see before/after.

```bash
MONGO_URI=mongodb://127.0.0.1:27017/wakeel_bench TENANT_ID=bench CHANNEL_ID=bench-1 THREADS=100000 MESSAGES=5 \
node scripts/bench/seed-inbox.js

MONGO_URI=mongodb://127.0.0.1:27017/wakeel_bench TENANT_ID=bench node scripts/bench/inbox-explain.js
MONGO_URI=mongodb://127.0.0.1:27017/wakeel_bench TENANT_ID=bench node scripts/bench/inbox-explain.js --create-indexes
```

## 3. The website widget (`widget-load.js`)

Many visitors chatting on a website widget at once, the way `widget.js` does it, while the team replies to
random open chats (`REPLIES_PER_SECOND`, default 5). Each visitor writes one message, then waits for news:

- `MODE=long` (today's widget): an open chat keeps one request waiting on the server for up to 25 s and gets
  the next message the moment it is saved; a closed chat asks every 15 s.
- `MODE=short` (the widget before long polling): an open chat asks every 3 s, a closed one every 15 s.

It reports how long a team reply takes to reach the visitor's screen, how many requests per second the
server took, and how fast it answered. The script signs its visitors and the team itself, so it needs the
server's `JWT_SECRET` (a test server only) and the widget's account (`TENANT_ID`, with Live Chat in its plan).

```bash
BASE_URL=http://localhost:3000 WIDGET_ID=<id of a test widget> SECRET=<JWT_SECRET of that server> \
TENANT_ID=<the widget's account> MODE=long VISITORS=300 OPEN_SHARE=1 SECONDS=60 \
node scripts/bench/widget-load.js
```

Use a fresh test account for each big run: every new conversation opens a ticket, and the next ticket number
is read with a scan of all of the account's tickets (`tickets.service.js` `_nextNumber`), so an account with
thousands of tickets from earlier runs slows the first messages down.

## Measured on 2026-11-28 (a laptop: Docker MongoDB 7, MySQL 8, Redis 7; one api + one worker process)

Inbox, 100,000 conversations and 500,000 messages of one account, 50 results asked for:

| Query | Without the indexes | With the indexes of `src/models/mongo` |
|---|---|---|
| inbox list, all numbers | reads 100,000 documents, sorts in memory, 26 ms | reads 50, 0 ms |
| inbox list, one number | reads 100,000, sorts in memory, 27 ms | reads 50, 0 ms |
| inbox list, page 20 | reads 100,000, sorts in memory, 25 ms | reads 50 (1,000 index keys), 1 ms |
| one conversation, messages | reads 500,000, sorts in memory, 138 ms | reads 5, 0 ms |
| one conversation, count | reads 500,000, 91 ms | reads 5, 0 ms |

Production had single-field indexes (`tenantId`, `channelId`, `threadId`) before, so its "before" sat between the
two columns: no full scan, but every inbox page still sorted all of the account's conversations in memory.

Incoming messages (`inbound-load.js`, worker concurrency 10):

| Load | Webhook acknowledged (p50 / p95 / max) | Message saved in the conversation (p50 / p95 / max) | Queue after the run |
|---|---|---|---|
| 50 messages/s for 60 s, 500 customers (3,000 messages) | 18 / 25 / 34 ms | 94 / 252 / 448 ms | empty, 0 failed |
| 150 messages/s for 30 s, 1,500 customers (4,500 messages) | 22 / 36 / 114 ms | 258 / 742 / 896 ms | empty, 0 failed |

At 150/s the time is mostly waiting in the queue (p95 691 ms): one worker process with concurrency 10 is
near its limit there. Raising the Meta webhook worker's concurrency, or a second `whatsapp-worker` process,
is the next step when real traffic approaches that. Targets (2 s for a message to reach the agent's screen)
held in both runs.

Website widget (`widget-load.js`, one api process, every visitor with the chat window open):

| Open chat windows | "New messages?" requests/s | p50 / p95 / p99 | First message (new conversation) p50 / p95 | api CPU |
|---|---|---|---|---|
| 300 | 96 | 7 / 14 / 19 ms | 21 / 60 ms | 40% of a core |
| 1,500 | 483 | 2 / 4 / 7 ms | 20 / 50 ms | 89% |
| 3,000 | 939 | 1 / 4 / 21 ms | 1,123 / 4,001 ms | 125% (saturated) |

Each poll is cheap (indexed, 1–7 ms), but every open window is a request every 3 s: one api process runs out
of CPU near 900 requests/s (about 3,000 open windows), and the first to suffer are new conversations. Pushing
new messages to the widget (server-sent events) instead of polling removes that cost.

## Measured on 2026-12-08: the widget with long polling (same laptop, one api process)

The team replies 5 times a second to random open chats; every visitor has the chat window open. CPU is the
CPU time the api process used after all visitors had joined, divided by the time passed.

| Open chat windows | Widget | "New messages?" requests/s | Team reply reaches the visitor (p50 / p95 / max) | api CPU |
|---|---|---|---|---|
| 300 | every 3 s (before) | 97 | 1,376 / 2,757 / 3,203 ms | about 20% of a core |
| 300 | long polling (now) | 15 | 34 / 46 / 106 ms | about 7% |
| 1,500 | every 3 s (before) | 485 | 1,513 / 2,921 / 3,091 ms | 28% |
| 1,500 | long polling (now) | 67 | 16 / 28 / 512 ms | 8% |

Long polling sends a reply to the visitor in tens of milliseconds instead of up to 3 s, with about 7 times
fewer requests and a third of the CPU. Memory was the same (about 470 MB at 1,500 windows: a waiting request
costs little). 3,000 windows were not run this time (the laptop ran out of disk and memory for other reasons);
by the numbers above, long polling would take about 135 requests/s there, against the ~900/s at which one api
process saturated with 3 s polling.
