// The AI status page's API: what it reports, and that a key never leaves
// the server whole. No request here reaches a real provider.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { providers } = require('../services/ai/providerConfig');
const keyManager = require('../services/ai/keyManager');

before(h.start);
after(h.stop);

test('status lists every provider, its models and masked keys', async () => {
  const res = await h.api('GET', '/ai/status');
  assert.equal(res.status, 200);
  const names = res.body.providers.map((p) => p.name);
  assert.deepEqual(names.sort(), Object.keys(providers).sort());
  const groq = res.body.providers.find((p) => p.name === 'groq');
  const text = groq.sections.find((s) => s.type === 'text');
  assert.deepEqual(text.models.map((m) => m.id), providers.groq.text.models);
  assert.equal(text.priority, 1);
  assert.ok(text.rateLimit.requestsPerMinute > 0);
  assert.ok(res.body.startedAt <= res.body.now);
});

test('no configured key appears in the status, even inside an error message', async () => {
  const keys = Object.values(providers).flatMap((p) => ['text', 'vision', 'audio'].flatMap((t) => (p[t] ? p[t].keys : [])));
  const fake = 'sk-test-0123456789abcdefghijklmnop';
  if (providers.groq.text.keys.length) {
    keyManager.recordKeyError('groq', 'text', 0, { message: `groq (m) request failed: {"error":{"message":"bad key ${providers.groq.text.keys[0]}"}}`, status: 401 });
  }
  const body = JSON.stringify((await h.api('GET', '/ai/status')).body);
  for (const key of [...keys, fake].filter((k) => k && k.length >= 8)) {
    assert.ok(!body.includes(key), 'a full key was sent to the page');
  }
  assert.equal(keyManager.maskKey(fake), 'sk-t…mnop');
});

test('testing a model that is not configured is refused', async () => {
  const res = await h.api('POST', '/ai/test', { provider: 'groq', type: 'text', model: 'not-a-model' });
  assert.equal(res.status, 400);
});

test('the status page needs a signed-in session', async () => {
  const res = await h.api('GET', '/ai/status', undefined, { cookie: null });
  assert.equal(res.status, 401);
});
