// Wakes the website-widget requests waiting for a conversation's next message (long polling), whichever
// process saved it: the API (team replies), the worker (flows, AI agent) or the sessions process. Every
// process publishes the conversation id to Redis; the API process listens and wakes its waiting requests.
// Without Redis (one process, tests) the same events stay inside the process.
const { EventEmitter } = require('events');
const logger = require('../utils/logger');

const CHANNEL = 'chat:new-message';
const NO_LISTENER_WAIT_MS = 3000; // Redis in use but our listener is down: wait briefly, as the old polling did

const local = new EventEmitter();
local.setMaxListeners(0);
let subscriber = null;
let listening = false;

const redis = () => require('../config/redis').redisClient;
const redisInUse = () => redis().status === 'ready';

/** API process, once Redis is connected: hear the new messages of every process */
async function start() {
  if (subscriber) return;
  subscriber = redis().duplicate();
  subscriber.on('message', (_channel, threadId) => local.emit(threadId));
  subscriber.on('ready', () => { listening = true; });
  subscriber.on('close', () => { listening = false; });
  subscriber.on('error', (e) => logger.warn(`[ChatWake] ${e.message}`));
  await subscriber.connect();
  await subscriber.subscribe(CHANNEL);
  listening = true;
}

function stop() {
  if (subscriber) subscriber.disconnect();
  subscriber = null;
  listening = false;
}

/** A conversation got a message */
function publish(threadId) {
  if (!threadId) return;
  const id = String(threadId);
  if (!redisInUse()) return local.emit(id);
  redis().publish(CHANNEL, id).catch(() => local.emit(id));
}

/**
 * Resolves when the conversation gets a message, or after `ms`. Create it BEFORE reading the messages, so a
 * message saved in between still wakes it; `cancel()` when it is not needed.
 */
function waiter(threadId, ms) {
  const id = String(threadId);
  let done;
  const promise = new Promise((resolve) => {
    const timer = setTimeout(() => done(), listening || !redisInUse() ? ms : Math.min(ms, NO_LISTENER_WAIT_MS));
    if (timer.unref) timer.unref();
    done = () => { clearTimeout(timer); local.off(id, done); resolve(); };
    local.on(id, done);
  });
  return { promise, cancel: () => done() };
}

module.exports = { start, stop, publish, waiter, CHANNEL };
