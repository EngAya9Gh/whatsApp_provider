// A new account can try the product right away: at sign-up it gets the features chosen in the admin console
// (Settings › New accounts, stored as signupFeatures; everything when never set) on top of its plan, and the
// official Meta area when any Meta feature is open. The database is a test double.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { inject, fromRoot } = require('./helpers/env');

let created = [];
let globalSettings = null;
let freeFlags = [];
inject(fromRoot('src/config/prisma.js'), {
  tenant: {
    findUnique: async () => null,
    create: async ({ data }) => { created.push(data); return { id: `T${created.length}`, ...data }; }
  },
  planSetting: { findUnique: async ({ where }) => (where.planCode === 'FREE' ? { planCode: 'FREE', limit: 10, featureFlags: freeFlags } : null) },
  systemSetting: { findUnique: async () => globalSettings }
});

const authService = require(fromRoot('src/modules/auth/auth.service'));
const { ALL_FEATURES, signupAccess } = require(fromRoot('src/config/features'));

beforeEach(() => {
  created = [];
  globalSettings = null;
  freeFlags = [];
});

const signUp = () => authService.register({ name: 'Shop', email: `s${Date.now()}@t`, password: 'secret12' });

test('never configured: a new account gets every feature, the Meta area included', async () => {
  await signUp();
  const t = created[0];
  assert.strictEqual(t.plan, 'FREE');
  assert.strictEqual(t.monthlyLimit, 10, 'the plan still sets the message limit');
  assert.strictEqual(t.metaEnabled, true);
  assert.deepStrictEqual(Object.keys(t.customFeatures).sort(), [...ALL_FEATURES].sort());
  assert.ok(Object.values(t.customFeatures).every(v => v === true));
});

test('the admin chose what opens: only those, and only what the plan does not already have', async () => {
  freeFlags = ['LIVE_CHAT'];
  globalSettings = { id: 'GLOBAL', data: { signupFeatures: ['META_API', 'META_TEMPLATES', 'LIVE_CHAT', 'NOT_A_FEATURE'] } };
  await signUp();
  assert.deepStrictEqual(created[0].customFeatures, { META_API: true, META_TEMPLATES: true });
  assert.strictEqual(created[0].metaEnabled, true);
});

test('nothing chosen: the plan alone, no Meta area unless the plan has it', async () => {
  globalSettings = { id: 'GLOBAL', data: { signupFeatures: [] } };
  await signUp();
  assert.strictEqual(created[0].customFeatures, undefined);
  assert.strictEqual(created[0].metaEnabled, false);

  assert.strictEqual(signupAccess(['META_CAMPAIGN'], { signupFeatures: [] }).metaEnabled, true, 'a plan with a Meta feature');
});
