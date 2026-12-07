// Who the customer is in the business's own system (channels/contact.identity), shared by the website widget's
// signed-in users and the API channel: the checks on each field, strict and lenient, and the hash the
// business's server makes. Secrets are generated at run time.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { fromRoot } = require('./helpers/env');

const { normalizeIdentity, identityHash, hashMatches, identityInfo } = require(fromRoot('src/modules/channels/contact.identity'));

test('a full identity: the id as text, a Saudi number with 966, attributes kept as given', () => {
  const { identity, errors } = normalizeIdentity({
    id: 12345, name: ' سارة أحمد ', email: 'sara@example.com', phone: '0500000001',
    attributes: { company: 'الأفق', plan: 'Pro', seats: 12, vip: true, 'رقم الحساب': 'A-77', empty: '' }
  });
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(identity, {
    userId: '12345', name: 'سارة أحمد', email: 'sara@example.com', phone: '966500000001',
    attributes: { company: 'الأفق', plan: 'Pro', seats: 12, vip: true, 'رقم الحساب': 'A-77' }
  });
  assert.deepStrictEqual(identityInfo(identity), {
    userId: '12345', email: 'sara@example.com', phone: '966500000001',
    attributes: { company: 'الأفق', plan: 'Pro', seats: 12, vip: true, 'رقم الحساب': 'A-77' }, verified: true
  });
  assert.strictEqual(identityInfo({ userId: '1', attributes: {} }).attributes, null, 'no attributes: none kept');
});

test('the id is required, 1 to 128 characters, on one line', () => {
  for (const bad of [undefined, null, 'x'.repeat(129), '', '   ', 'a\nb', { id: 1 }]) {
    const { identity, errors } = normalizeIdentity({ id: bad }, { strict: false });
    assert.strictEqual(identity, null, `id ${JSON.stringify(bad)}`);
    assert.strictEqual(errors.length, 1);
  }
  assert.strictEqual(normalizeIdentity('12345').identity, null, 'not an object');
  assert.strictEqual(normalizeIdentity({ id: ' u-1 ' }).identity.userId, 'u-1');
});

test('strict (API channel): every wrong field is named; lenient (widget): wrong optional fields are left out', () => {
  const input = {
    id: 'u1', name: 'x'.repeat(81), email: 'not-an-email', phone: '12',
    attributes: { ok: 'yes', 'bad.key': 1, __proto__x: 1, nested: { a: 1 }, long: 'y'.repeat(201) }
  };
  const strict = normalizeIdentity(input);
  assert.strictEqual(strict.identity, null);
  assert.strictEqual(strict.errors.length, 7, strict.errors.join(' | '));
  assert.ok(strict.errors.some(e => e.includes('user.email')));
  assert.ok(strict.errors.some(e => e.includes('user.phone')));

  const lenient = normalizeIdentity(input, { strict: false });
  assert.deepStrictEqual(lenient.errors, []);
  assert.deepStrictEqual(lenient.identity, { userId: 'u1', name: null, email: null, phone: null, attributes: { ok: 'yes' } });

  const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, i]));
  assert.ok(normalizeIdentity({ id: 'u1', attributes: many }).errors[0].includes('at most 20'));
  assert.strictEqual(Object.keys(normalizeIdentity({ id: 'u1', attributes: many }, { strict: false }).identity.attributes).length, 20);
  assert.ok(normalizeIdentity({ id: 'u1', attributes: [1, 2] }).errors[0].includes('object'));
});

test('the hash: HMAC-SHA256 of the id with the secret, in hex; compared in constant time', () => {
  const secret = crypto.randomBytes(32).toString('hex');
  const other = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHmac('sha256', secret).update('12345').digest('hex');
  assert.strictEqual(identityHash(secret, 12345), hash, 'a number id is hashed as its text');
  assert.strictEqual(hashMatches(secret, '12345', hash), true);
  assert.strictEqual(hashMatches(secret, '12345', hash.toUpperCase()), true);
  assert.strictEqual(hashMatches(secret, '12346', hash), false, 'another user');
  assert.strictEqual(hashMatches(other, '12345', hash), false, 'another secret');
  assert.strictEqual(hashMatches(secret, '12345', hash.slice(0, 63)), false);
  assert.strictEqual(hashMatches(secret, '12345', undefined), false);
  assert.strictEqual(hashMatches(null, '12345', hash), false, 'no secret, nothing matches');
});
