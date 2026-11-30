// Website widgets wait on the server for a conversation's next message: every new message, from whichever
// process, wakes the requests waiting for that conversation only. No Redis here: events stay in the process.
const { test } = require('node:test');
const assert = require('node:assert');
const { fromRoot } = require('./helpers/env');

const chatWake = require(fromRoot('src/services/chatWake'));
const socketService = require(fromRoot('src/services/socket.service'));

const settled = (promise) => Promise.race([promise.then(() => true), new Promise(r => setTimeout(() => r(false), 40))]);

test('a waiter wakes for its own conversation only, and can be cancelled or time out', async () => {
  const a = chatWake.waiter('A', 60000);
  chatWake.publish('B');
  assert.strictEqual(await settled(a.promise), false);
  chatWake.publish('A');
  assert.strictEqual(await settled(a.promise), true);

  const b = chatWake.waiter('B', 60000);
  b.cancel();
  assert.strictEqual(await settled(b.promise), true);

  const c = chatWake.waiter('C', 10);
  assert.strictEqual(await settled(c.promise), true, 'gives up after its time');
});

test('a new Live Chat message (the dashboard event) wakes the widgets waiting for that conversation', async () => {
  const sent = [];
  socketService.init({ to: (room) => ({ emit: (event) => sent.push([room, event]) }) });
  const w = chatWake.waiter('th9', 60000);
  socketService.emitToTenant('T', 'thread_updated', { id: 'th9' });
  assert.strictEqual(await settled(w.promise), false, 'only a new message wakes it');
  socketService.emitToTenant('T', 'new_chat_message', { threadId: 'th9', content: 'hi' });
  assert.strictEqual(await settled(w.promise), true);
  assert.ok(sent.some(([room, event]) => room === 'tenant_T' && event === 'new_chat_message'), 'the dashboards still get it');
});
