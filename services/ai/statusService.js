// What the AI status page shows: every provider, its keys (masked -- a key
// is never sent to the browser) and models, the limits that apply, and
// whether each one is working -- from what real requests have done since
// the server started (keyManager.js), plus checks run on demand:
//   checkKeys()   asks each provider about each key and lists its models.
//                 Uses metadata endpoints, not the free generation quota.
//   testModel()   sends one tiny prompt to one model (one request of quota).
//   testChain()   one tiny prompt through the normal fallback chain: shows
//                 which provider/model actually answers right now.

const { providers, PRIORITY } = require('./providerConfig');
const keyManager = require('./keyManager');
const aiRouter = require('./aiRouter');
const callProvider = require('./providerAdapters');
const stripThinkTags = require('./utils/stripThinkTags');

const TYPES = ['text', 'vision', 'audio'];
const LABELS = { groq: 'Groq', openrouter: 'OpenRouter', nvidia: 'NVIDIA', cloudflare: 'Cloudflare Workers AI', tokenrouter: 'TokenRouter' };
const PURPOSES = { text: 'Chat, planning, news and leads', vision: 'Reading images', audio: 'Speech to text (voice)' };
// Speech to text only goes to Groq (transcriptionService.js).
const ORDER = { ...PRIORITY, audio: ['groq'] };
const CHECK_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 30_000;
const TEST_MESSAGES = [{ role: 'user', content: 'Reply with just the word OK.' }];

// provider -> { ids: Set, at } from the last checkKeys().
const listedModels = new Map();

async function httpGet(url, key) {
  const res = await fetch(url, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status, ok: res.ok, body };
}

const modelIds = (body) => (Array.isArray(body?.data) ? body.data.map((m) => m.id).filter(Boolean) : null);

// How each provider's key is checked. `proves`: a 200 means the key itself
// was accepted (not just that the provider is up).
const KEY_CHECKS = {
  groq: { proves: true, run: (key) => httpGet(`${providers.groq.baseURL}/models`, key) },
  openrouter: { proves: true, run: (key) => httpGet('https://openrouter.ai/api/v1/key', key) },
  nvidia: { proves: false, run: (key) => httpGet(`${providers.nvidia.baseURL}/models`, key) },
  tokenrouter: { proves: false, run: (key) => httpGet(`${providers.tokenrouter.baseURL}/models`, key) },
  cloudflare: {
    proves: true,
    run: async (key) => {
      // User-owned tokens verify here; account-owned ones under the account.
      const first = await httpGet('https://api.cloudflare.com/client/v4/user/tokens/verify', key);
      if (first.ok || !process.env.CLOUDFLARE_ACCOUNT_ID) return first;
      const second = await httpGet(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/tokens/verify`, key);
      return second.ok ? second : first;
    },
  },
};

const MODEL_LISTS = {
  groq: (key) => httpGet(`${providers.groq.baseURL}/models`, key),
  openrouter: () => httpGet('https://openrouter.ai/api/v1/models'),
  nvidia: (key) => httpGet(`${providers.nvidia.baseURL}/models`, key),
  tokenrouter: (key) => httpGet(`${providers.tokenrouter.baseURL}/models`, key),
};

// The keys a provider has, by index -- the same strings serve each type.
function providerKeys(name) {
  const longest = TYPES.map((t) => providers[name][t]?.keys || []).reduce((a, b) => (b.length > a.length ? b : a), []);
  return longest;
}

function describeCheck(name, result, proves) {
  const { status, ok, body } = result;
  if (status === 401 || status === 403) return { ok: false, proven: true, httpStatus: status, detail: `Key rejected (HTTP ${status})` };
  if (status === 429) return { ok: false, proven: true, httpStatus: status, detail: 'Key works but is rate-limited right now (HTTP 429)' };
  if (!ok) return { ok: false, proven: false, httpStatus: status, detail: keyManager.shortError({ message: `HTTP ${status} ${JSON.stringify(body || '')}` }) };
  if (name === 'cloudflare') {
    const active = body?.result?.status === 'active';
    return { ok: active, proven: true, httpStatus: status, detail: active ? 'Token active' : `Token ${body?.result?.status || 'not active'}` };
  }
  if (name === 'openrouter') {
    const d = body?.data || {};
    return {
      ok: true,
      proven: true,
      httpStatus: status,
      detail: d.is_free_tier ? 'Key accepted · free tier (no credits bought)' : 'Key accepted',
      // Not d.label: OpenRouter's label is a partly masked copy of the key.
      account: {
        isFreeTier: d.is_free_tier ?? null,
        usage: d.usage ?? null,
        usageDaily: d.usage_daily ?? null,
        limit: d.limit ?? null,
        limitRemaining: d.limit_remaining ?? null,
        limitReset: d.limit_reset ?? null,
      },
    };
  }
  return {
    ok: true,
    proven: proves,
    httpStatus: status,
    detail: proves ? 'Key accepted' : "Provider reachable — this check can't confirm the key itself; test a model to be sure",
  };
}

async function checkProvider(name) {
  const keys = providerKeys(name);
  const check = KEY_CHECKS[name];
  if (check) {
    await Promise.all(
      keys.map(async (key, index) => {
        let result;
        try {
          result = describeCheck(name, await check.run(key), check.proves);
        } catch (err) {
          result = { ok: false, proven: false, httpStatus: null, detail: `Couldn't reach ${LABELS[name] || name}: ${keyManager.shortError(err)}` };
        }
        keyManager.recordKeyCheck(name, index, result);
      })
    );
  }
  const list = MODEL_LISTS[name];
  if (list && keys.length) {
    try {
      const res = await list(keys[0]);
      const ids = res.ok ? modelIds(res.body) : null;
      if (ids) listedModels.set(name, { ids: new Set(ids), at: Date.now() });
    } catch {
      /* the model list is a nice-to-have; keep the last one */
    }
  }
}

async function checkKeys() {
  await Promise.all(Object.keys(providers).map(checkProvider));
  return getStatus();
}

function keyEntry(name, type, index, key) {
  const s = keyManager.keyStatusFor(name, type, index);
  const check = keyManager.keyCheckFor(name, index);
  const now = Date.now();
  let state;
  if (s.status === 'invalid') state = 'invalid';
  else if (s.status === 'cooldown' && s.cooldownUntil > now) state = 'cooldown';
  else if (s.lastErrorAt && (!s.lastOkAt || s.lastErrorAt > s.lastOkAt)) state = 'error';
  else if (s.lastOkAt) state = 'working';
  else if (check) state = check.ok ? (check.proven ? 'verified' : 'reachable') : 'error';
  else state = 'unused';
  return {
    index,
    masked: keyManager.maskKey(key),
    state,
    cooldownUntil: state === 'cooldown' ? s.cooldownUntil : null,
    requestsLastMinute: s.requestsLastMinute,
    lastOkAt: s.lastOkAt,
    lastErrorAt: s.lastErrorAt,
    lastError: s.lastError,
    lastHttpStatus: s.lastHttpStatus,
    limits: s.limits,
    check,
  };
}

function modelEntry(name, type, model) {
  const s = keyManager.modelStatusFor(name, type, model);
  const listed = listedModels.has(name) ? listedModels.get(name).ids.has(model) : null;
  let state = 'unknown';
  if (s.lastOkAt && (!s.lastErrorAt || s.lastOkAt >= s.lastErrorAt)) state = 'working';
  else if (s.lastErrorAt) state = 'failing';
  else if (listed === false) state = 'missing';
  return { id: model, state, listed, ...s };
}

function sectionState(config, keys, models) {
  if (!config.keys.length) return 'no-keys';
  if (keys.every((k) => k.state === 'invalid' || k.state === 'cooldown')) return 'down';
  if (models.some((m) => m.state === 'working')) return 'working';
  if (models.every((m) => m.state === 'failing' || m.state === 'missing')) return 'failing';
  return 'unknown';
}

function getStatus() {
  const list = Object.entries(providers).map(([name, provider]) => {
    const sections = TYPES.filter((type) => provider[type]).map((type) => {
      const config = provider[type];
      const keys = config.keys.map((key, index) => keyEntry(name, type, index, key));
      const models = config.models.map((model) => modelEntry(name, type, model));
      const order = ORDER[type] || [];
      return {
        type,
        purpose: PURPOSES[type],
        priority: order.includes(name) ? order.indexOf(name) + 1 : null,
        prioritySize: order.length,
        rateLimit: config.rateLimit,
        testable: type === 'text',
        state: sectionState(config, keys, models),
        keys,
        models,
      };
    });
    return {
      name,
      label: LABELS[name] || name,
      keyCount: providerKeys(name).length,
      modelsListedAt: listedModels.has(name) ? listedModels.get(name).at : null,
      sections,
    };
  });
  return {
    startedAt: keyManager.startedAt,
    now: Date.now(),
    order: ORDER,
    lastAnswers: keyManager.lastAnswers(),
    providers: list,
  };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`No answer within ${ms / 1000} s`), { status: 408 })), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// One tiny prompt to one text model, through the same key tracking as real
// requests -- so a pass or failure here shows on the page like any other.
async function testModel(name, type, model) {
  const config = providers[name]?.[type];
  if (!config || !config.models.includes(model)) {
    throw Object.assign(new Error('Unknown provider or model.'), { status: 400 });
  }
  if (type !== 'text') throw Object.assign(new Error('Only text models can be tested from here.'), { status: 400 });
  const keyInfo = keyManager.getAvailableKey(name, type);
  if (!keyInfo) {
    return { ok: false, error: 'No usable key right now — all are cooling down, invalid, at their per-minute limit, or not set.' };
  }
  keyManager.recordRequest(name, type, keyInfo.index);
  const started = Date.now();
  try {
    const raw = await withTimeout(
      callProvider(name, type, keyInfo.key, model, { messages: TEST_MESSAGES }, (headers) =>
        keyManager.recordLimits(name, type, keyInfo.index, headers)
      ),
      TEST_TIMEOUT_MS
    );
    const { text, isEmpty } = stripThinkTags(raw);
    if (isEmpty) throw Object.assign(new Error('Answered with nothing but its reasoning'), { status: 422 });
    const ms = Date.now() - started;
    keyManager.markHealthy(name, type, keyInfo.index);
    keyManager.recordModelResult(name, type, model, { ok: true, ms });
    return { ok: true, ms, reply: text.slice(0, 80), key: keyManager.maskKey(keyInfo.key) };
  } catch (err) {
    const ms = Date.now() - started;
    const kind = aiRouter.classifyError(err);
    if (kind === 'key_level' && err.status === 429) keyManager.markCooldown(name, type, keyInfo.index, err);
    else if (kind === 'key_level') keyManager.markInvalid(name, type, keyInfo.index, err);
    else if (kind === 'bad_request') keyManager.recordKeyError(name, type, keyInfo.index, err);
    keyManager.recordModelResult(name, type, model, { ok: false, err, ms });
    return { ok: false, ms, error: keyManager.shortError(err), httpStatus: err.status || null, key: keyManager.maskKey(keyInfo.key) };
  }
}

// The normal fallback chain with a tiny prompt: whichever answers is what
// chat would use right now.
async function testChain() {
  const started = Date.now();
  try {
    const { provider, model, text } = await withTimeout(aiRouter.route('text', { messages: TEST_MESSAGES }), TEST_TIMEOUT_MS * 3);
    return { ok: true, provider, model, ms: Date.now() - started, reply: String(text).slice(0, 80) };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: keyManager.shortError(err) };
  }
}

module.exports = { getStatus, checkKeys, testModel, testChain };
