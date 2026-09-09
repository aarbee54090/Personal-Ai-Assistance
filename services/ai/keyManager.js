// Layer 2: live health tracking per key.
//
// Keeps in-memory state for every (provider, type, keyIndex) combination:
// whether it's healthy, on cooldown, or permanently marked invalid, and a
// rolling window of recent request timestamps for rate-limit awareness.
//
// getAvailableKey(provider, type) returns the healthiest available key for
// that provider/type, or null if none qualify right now.

const { providers } = require('./providerConfig');

// Map<"provider:type:index", { status, cooldownUntil, requestTimestamps }>
const keyState = new Map();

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
    });
  }
  return keyState.get(k);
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
function markCooldown(provider, type, index) {
  const config = providers[provider][type];
  const state = getOrInitState(provider, type, index);
  state.status = 'cooldown';
  state.cooldownUntil = Date.now() + config.rateLimit.cooldownMs;
}

// Auth failure / clearly dead key -> permanently skipped until process restart
// (or until an explicit markHealthy reset, e.g. after rotating the actual key).
function markInvalid(provider, type, index) {
  const state = getOrInitState(provider, type, index);
  state.status = 'invalid';
}

function markHealthy(provider, type, index) {
  const state = getOrInitState(provider, type, index);
  if (state.status !== 'invalid') state.status = 'healthy';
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
};
