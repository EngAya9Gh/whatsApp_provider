// Ticket numbers from each account's counter (ticket_counters) on a real MySQL database: tickets of one
// account made at the same moment get different numbers in order, a new counter starts after the highest
// number already in use, accounts do not share numbers, and a number given outside the counter is skipped.
// Needs TEST_MYSQL_URL (a user that may create databases). The database it creates starts with wakeel_test_.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { ROOT, fromRoot, skipUnless } = require('./helpers/env');

const skip = skipUnless('TEST_MYSQL_URL');
const base = (process.env.TEST_MYSQL_URL || '').replace(/\/+$/, '');
const dbName = `wakeel_test_counter_${Date.now().toString(36)}`;

let admin;
let prisma;
let tickets;
before(async () => {
  if (skip) return;
  const { PrismaClient } = require(fromRoot('node_modules/@prisma/client'));
  admin = new PrismaClient({ datasources: { db: { url: `${base}/mysql` } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE \`${dbName}\``);
  const url = `${base}/${dbName}`;
  execFileSync(fromRoot('node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: ROOT, env: { ...process.env, DATABASE_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: '1' }, stdio: 'pipe'
  });
  // The app's one client (src/config/prisma) reads this when it is made
  process.env.DATABASE_URL = url;
  prisma = require(fromRoot('src/config/prisma'));
  tickets = require(fromRoot('src/modules/tickets/tickets.service'));

  await prisma.$executeRawUnsafe(`INSERT INTO tenants (id, name, email, password_hash, updated_at) VALUES
    ('T1','A','a@x','x',NOW(3)), ('T2','B','b@x','x',NOW(3))`);
  await prisma.$executeRawUnsafe(`INSERT INTO whatsapp_channels (id, tenant_id, provider_type, updated_at) VALUES
    ('c1','T1','META_CLOUD',NOW(3)), ('c2','T2','META_CLOUD',NOW(3))`);
  // Tickets from before the counter: the highest one is #TK-0007
  await prisma.$executeRawUnsafe(`INSERT INTO tickets (id, tenant_id, channel_id, thread_id, ticket_number, updated_at) VALUES
    ('old1','T1','c1','th','#TK-0003',NOW(3)), ('old2','T1','c1','th','#TK-0007',NOW(3))`);
});
after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${dbName}\``).catch(() => {});
  await admin.$disconnect();
});

const insert = (tenantId, channelId) => (ticketNumber) =>
  prisma.ticket.create({ data: { tenantId, channelId, threadId: 'th', ticketNumber } });
const open = (tenantId, channelId) => tickets._insertNumbered(tenantId, insert(tenantId, channelId));
const counterOf = async (tenantId) => {
  const rows = await prisma.$queryRaw`SELECT last_number AS n FROM ticket_counters WHERE tenant_id = ${tenantId}`;
  return rows.length ? Number(rows[0].n) : null;
};
const numbers = (from, count) => Array.from({ length: count }, (_, i) => `#TK-${String(from + i).padStart(4, '0')}`);

test('tickets of one account opened at the same moment get different numbers, in order after the highest one', { skip, timeout: 120000 }, async () => {
  assert.strictEqual(await counterOf('T1'), null, 'no counter before the first new ticket');
  const made = await Promise.all(Array.from({ length: 40 }, () => open('T1', 'c1')));
  assert.deepStrictEqual(made.map(t => t.ticketNumber).sort(), numbers(8, 40));
  assert.strictEqual(await counterOf('T1'), 47);
});

test('each account counts on its own', { skip, timeout: 60000 }, async () => {
  const made = await Promise.all(Array.from({ length: 10 }, () => open('T2', 'c2')));
  assert.deepStrictEqual(made.map(t => t.ticketNumber).sort(), numbers(1, 10));
  assert.strictEqual(await counterOf('T1'), 47, 'the other account is untouched');
});

test('a number given outside the counter is skipped, and a deleted number is not given again', { skip, timeout: 60000 }, async () => {
  // e.g. a process still on the old code during a deploy
  await insert('T1', 'c1')('#TK-0048');
  assert.strictEqual((await open('T1', 'c1')).ticketNumber, '#TK-0049');
  assert.strictEqual(await counterOf('T1'), 49);

  await prisma.ticket.delete({ where: { tenantId_ticketNumber: { tenantId: 'T1', ticketNumber: '#TK-0049' } } });
  assert.strictEqual((await open('T1', 'c1')).ticketNumber, '#TK-0050');
});

test('deleting an account deletes its counter', { skip, timeout: 60000 }, async () => {
  await prisma.tenant.delete({ where: { id: 'T2' } });
  assert.strictEqual(await counterOf('T2'), null);
});
