// Layer 2: live health tracking per key.
//
// Keeps in-memory state for every (provider, type, keyIndex) combination:
// whether it's healthy, on cooldown, or permanently marked invalid, and a
// rolling window of recent request timestamps for rate-limit awareness.
//
// getAvailableKey(provider, type) returns the healthiest available key for
// that provider/type, or null if none qualify right now.
//
// It also remembers, for the AI status page (statusService.js): how each
// model last did, what each provider's rate-limit headers last said, and
// which provider/model gave the last answer. All of it lives in memory, so
// it starts over whenever the server restarts.

const { providers } = require('./providerConfig');

const startedAt = Date.now();

// Map<"provider:type:index", { status, cooldownUntil, requestTimestamps, ... }>
const keyState = new Map();
// Map<"provider:type:model", { lastOkAt, lastErrorAt, lastError, ... }>
const modelState = new Map();
// Map<"provider:index", result of the last key check> -- a key is the same
// string for every type on its provider (detectKeys with one prefix).
const keyChecks = new Map();
// type -> { provider, model, at }
const lastAnswers = {};

function stateKey(provider, type, index) {
  return `${provider}:${type}:${index}`;
}

function getOrInitState(provider, type, index) {
  const k = stateKey(provider, type, index);
  if (!keyState.has(k)) {
    keyState.set(k, {
      status: 'healthy', // 'healthy' | 'cooldown' | 'invalid'
      cooldownUntil: null,
      requestTimestamps: [],
      lastOkAt: null,
      lastErrorAt: null,
      lastError: null,
      lastHttpStatus: null,
      limits: null, // what the provider's rate-limit headers last said
    });
  }
  return keyState.get(k);
}

function getModelState(provider, type, model) {
  const k = `${provider}:${type}:${model}`;
  if (!modelState.has(k)) {
    modelState.set(k, { lastOkAt: null, lastErrorAt: null, lastError: null, lastHttpStatus: null, okCount: 0, errorCount: 0, lastMs: null });
  }
  return modelState.get(k);
}

function pruneOldRequests(state) {
  const now = Date.now();
  state.requestTimestamps = state.requestTimestamps.filter((t) => now - t < 60_000);
}

function isOverRateLimit(state, rateLimit) {
  pruneOldRequests(state);
  return state.requestTimestamps.length >= rateLimit.requestsPerMinute;
}

// Returns { key, index, state } for the healthiest usable key, or null.
// "Healthiest" = not invalid, not on active cooldown, not currently
// rate-limited, preferring whichever key has the fewest recent requests
// (spreads load across multiple keys on the same provider).
function getAvailableKey(provider, type) {
  const config = providers[provider]?.[type];
  if (!config || !config.keys.length) return null;

  const now = Date.now();
  let best = null;

  config.keys.forEach((key, index) => {
    const state = getOrInitState(provider, type, index);

    if (state.status === 'invalid') return; // permanently skipped

    if (state.status === 'cooldown') {
      if (state.cooldownUntil && state.cooldownUntil > now) return; // still cooling down
      state.status = 'healthy'; // cooldown window has passed
    }

    if (isOverRateLimit(state, config.rateLimit)) return;

    if (!best || state.requestTimestamps.length < best.state.requestTimestamps.length) {
      best = { key, index, state };
    }
  });

  return best;
}

function recordRequest(provider, type, index) {
  const state = getOrInitState(provider, type, index);
  state.requestTimestamps.push(Date.now());
}

// Rate-limited (429) -> temporary cooldown, will recover on its own.
function markCooldown(provider, type, index, err) {
  const config = providers[provider][type];
  const state = getOrInitState(provider, type, index);
  state.status = 'cooldown';
  state.cooldownUntil = Date.now() + config.rateLimit.cooldownMs;
  if (err) noteKeyError(state, err);
}

// Auth failure / clearly dead key -> permanently skipped until process restart
// (or until an explicit markHealthy reset, e.g. after rotating the actual key).
function markInvalid(provider, type, index, err) {
  const state = getOrInitState(provider, type, index);
  state.status = 'invalid';
  if (err) noteKeyError(state, err);
}

function markHealthy(provider, type, index) {
  const state = getOrInitState(provider, type, index);
  if (state.status !== 'invalid') state.status = 'healthy';
  state.lastOkAt = Date.now();
}

// ---------- what the status page shows ----------

// Every configured key, so an error message that echoes one back can't
// carry it to the page.
const ALL_KEYS = [
  ...new Set(
    Object.values(providers).flatMap((p) => ['text', 'vision', 'audio'].flatMap((type) => (p[type] ? p[type].keys : [])))
  ),
].filter((k) => k && k.length >= 8);

function maskKey(key) {
  if (!key) return '';
  return key.length >= 16 ? `${key.slice(0, 4)}…${key.slice(-4)}` : '••••';
}

// A provider's error, cut down to the part a person can read: the
// message inside its JSON body when there is one.
function shortError(err) {
  let text = String((err && err.message) || err || 'Unknown error');
  const json = text.indexOf('{');
  if (json !== -1) {
    try {
      const body = JSON.parse(text.slice(json));
      const inner = body?.error?.message || body?.message || body?.errors?.[0]?.message || body?.error;
      if (typeof inner === 'string' && inner.trim()) text = `${text.slice(0, json).replace(/request failed:\s*$/, '').trim()} ${inner}`.trim();
    } catch {
      /* not JSON after all: keep the raw text */
    }
  }
  for (const key of ALL_KEYS) text = text.split(key).join(maskKey(key));
  return text.length > 240 ? `${text.slice(0, 239)}…` : text;
}

function noteKeyError(state, err) {
  state.lastErrorAt = Date.now();
  state.lastError = shortError(err);
  state.lastHttpStatus = err && err.status ? err.status : null;
}

// A failure that says something about the key itself (as opposed to one
// model) -- recorded without changing whether the key is used.
function recordKeyError(provider, type, index, err) {
  noteKeyError(getOrInitState(provider, type, index), err);
}

// Groq sends x-ratelimit-{limit,remaining,reset}-{requests,tokens} on every
// answer; OpenRouter sends X-RateLimit-{Limit,Remaining,Reset}, mostly when
// it refuses. Whatever arrived is kept as-is for the page.
function parseLimitHeaders(headers) {
  if (!headers || typeof headers.get !== 'function') return null;
  const pick = (...names) => {
    for (const name of names) {
      const value = headers.get(name);
      if (value != null && value !== '') return value;
    }
    return null;
  };
  const requests = {
    limit: pick('x-ratelimit-limit-requests', 'x-ratelimit-limit'),
    remaining: pick('x-ratelimit-remaining-requests', 'x-ratelimit-remaining'),
    reset: pick('x-ratelimit-reset-requests', 'x-ratelimit-reset'),
  };
  const tokens = {
    limit: pick('x-ratelimit-limit-tokens'),
    remaining: pick('x-ratelimit-remaining-tokens'),
    reset: pick('x-ratelimit-reset-tokens'),
  };
  const retryAfter = pick('retry-after');
  const has = (o) => o.limit != null || o.remaining != null;
  if (!has(requests) && !has(tokens) && retryAfter == null) return null;
  return { requests: has(requests) ? requests : null, tokens: has(tokens) ? tokens : null, retryAfter, at: Date.now() };
}

function recordLimits(provider, type, index, headers) {
  const limits = parseLimitHeaders(headers);
  if (limits) getOrInitState(provider, type, index).limits = limits;
}

function recordModelResult(provider, type, model, { ok, err, ms } = {}) {
  const state = getModelState(provider, type, model);
  if (ms != null) state.lastMs = ms;
  if (ok) {
    state.lastOkAt = Date.now();
    state.okCount += 1;
  } else {
    state.lastErrorAt = Date.now();
    state.errorCount += 1;
    state.lastError = shortError(err);
    state.lastHttpStatus = err && err.status ? err.status : null;
  }
}

function recordAnswer(type, provider, model) {
  lastAnswers[type] = { provider, model, at: Date.now() };
}

// A key check (statusService.checkKeys) that proved the key works clears an
// earlier "invalid" -- the way to bring a key back without restarting the
// server. A 401 marks it invalid, the same as a refused request would.
function recordKeyCheck(provider, index, result) {
  keyChecks.set(`${provider}:${index}`, { ...result, at: Date.now() });
  for (const type of ['text', 'vision', 'audio']) {
    if (!providers[provider]?.[type]?.keys[index]) continue;
    const state = getOrInitState(provider, type, index);
    if (result.ok && result.proven) {
      if (state.status === 'invalid') state.status = 'healthy';
    } else if (result.httpStatus === 401) {
      state.status = 'invalid';
      noteKeyError(state, { message: result.detail, status: 401 });
    }
  }
}

function keyStatusFor(provider, type, index) {
  const state = getOrInitState(provider, type, index);
  pruneOldRequests(state);
  return { ...state, requestsLastMinute: state.requestTimestamps.length, requestTimestamps: undefined };
}

// Mostly for debugging / an admin/status endpoint.
function getSnapshot() {
  const snapshot = {};
  for (const [key, state] of keyState.entries()) {
    snapshot[key] = { ...state, requestTimestamps: undefined };
  }
  return snapshot;
}

module.exports = {
  getAvailableKey,
  recordRequest,
  markCooldown,
  markInvalid,
  markHealthy,
  getSnapshot,
  recordKeyError,
  recordLimits,
  recordModelResult,
  recordAnswer,
  recordKeyCheck,
  keyStatusFor,
  modelStatusFor: getModelState,
  keyCheckFor: (provider, index) => keyChecks.get(`${provider}:${index}`) || null,
  lastAnswers: () => ({ ...lastAnswers }),
  maskKey,
  shortError,
  startedAt,
};
