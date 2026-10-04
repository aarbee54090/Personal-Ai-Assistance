// Layer 3: the actual per-message routing logic.
//
// Flow, exactly as specified:
//   1. Get all providers for the request type, in fixed priority order.
//   2. For the first provider, grab its healthiest key.
//   3. Try that key against every model on that provider, one by one,
//      until one succeeds.
//   4. Error handling decides what happens next:
//      - model-level error (e.g. model doesn't exist)  -> next model, same key
//      - key-level error (rate-limited/invalid/auth)    -> stop trying models on
//        this key, try a second key on the same provider before giving up on it
//      - bad request / content policy                   -> skip this whole
//        provider immediately, no point retrying
//   5. If a provider is fully exhausted, move to the next provider in
//      priority order.
//   6. First success anywhere in the chain returns the answer.
//
// stripThinkTags() is applied centrally to every raw response: if what's
// left after stripping is empty, that's treated as a failure and rotation
// continues -- it never reaches the caller as a "successful" empty reply.

const { providers, PRIORITY } = require('./providerConfig');
const keyManager = require('./keyManager');
const callProvider = require('./providerAdapters');
const stripThinkTags = require('./utils/stripThinkTags');

class ProviderExhaustedError extends Error {}
class AllProvidersExhaustedError extends Error {}

// Maps an HTTP-style error into one of the three handling buckets.
// Conservative default: unknown errors are treated as model-level, since
// that's the cheapest retry (just try the next model) rather than
// prematurely burning a key or a whole provider on an ambiguous failure.
function classifyError(err) {
  const status = err.status;

  if (status === 400 || status === 403) return 'bad_request'; // malformed / content policy
  if (status === 401 || status === 429) return 'key_level'; // auth failure / rate-limited
  if (status === 404 || status === 422) return 'model_level'; // model missing, empty response, etc.

  return 'model_level';
}

// Tries every model on a single key. Returns text on first success.
// Throws a tagged error (`.kind`) so the caller knows how far to back off.
async function tryModelsOnKey(provider, type, keyInfo, models, payload) {
  let lastErr = null;

  for (const model of models) {
    const started = Date.now();
    try {
      keyManager.recordRequest(provider, type, keyInfo.index);
      const raw = await callProvider(provider, type, keyInfo.key, model, payload, (headers) =>
        keyManager.recordLimits(provider, type, keyInfo.index, headers)
      );

      const { text, isEmpty } = stripThinkTags(raw);
      if (isEmpty) {
        // Whole response was reasoning scratchpad with nothing real left --
        // treat exactly like any other model-level failure.
        throw Object.assign(new Error(`${provider}/${model}: empty after stripping <think> tags`), {
          status: 422,
        });
      }

      keyManager.markHealthy(provider, type, keyInfo.index);
      keyManager.recordModelResult(provider, type, model, { ok: true, ms: Date.now() - started });
      return { text, model };
    } catch (err) {
      const kind = classifyError(err);
      keyManager.recordModelResult(provider, type, model, { ok: false, err, ms: Date.now() - started });

      if (kind === 'bad_request') {
        throw Object.assign(err, { kind: 'bad_request' });
      }
      if (kind === 'key_level') {
        throw Object.assign(err, { kind: 'key_level' });
      }

      // model_level -> remember it, move on to the next model on this key
      lastErr = err;
      continue;
    }
  }

  throw Object.assign(lastErr || new Error(`${provider}: all models failed on this key`), {
    kind: 'model_level',
  });
}

// Tries up to two keys on one provider before declaring it exhausted.
async function tryProvider(provider, type, payload) {
  const config = providers[provider]?.[type];
  if (!config || !config.keys.length) {
    throw new ProviderExhaustedError(`${provider}: no ${type} keys configured`);
  }

  const MAX_KEY_ATTEMPTS = 2; // "try a second key on the same provider before giving up"
  let attempts = 0;

  while (attempts < MAX_KEY_ATTEMPTS) {
    const keyInfo = keyManager.getAvailableKey(provider, type);
    if (!keyInfo) break; // no healthy key left at all

    attempts++;

    try {
      return await tryModelsOnKey(provider, type, keyInfo, config.models, payload);
    } catch (err) {
      if (err.kind === 'bad_request') {
        // No point retrying this provider at all -- skip it entirely.
        console.error(`[aiRouter] ${provider}: bad request / content policy —`, err.message);
        keyManager.recordKeyError(provider, type, keyInfo.index, err);
        throw new ProviderExhaustedError(`${provider}: bad request / content policy, skipping`);
      }

      if (err.kind === 'key_level') {
        console.error(
          `[aiRouter] ${provider}: key-level failure (status ${err.status}) —`,
          err.message
        );
        if (err.status === 429) {
          keyManager.markCooldown(provider, type, keyInfo.index, err);
        } else {
          keyManager.markInvalid(provider, type, keyInfo.index, err);
        }
        continue; // loop grabs the next-healthiest key, if any
      }

      // model_level: every model on this key failed. Try another key too --
      // it might reach different quota/model access.
      console.error(`[aiRouter] ${provider}: all models failed on this key —`, err.message);
      continue;
    }
  }

  throw new ProviderExhaustedError(`${provider}: exhausted all available ${type} keys`);
}

// Main entry point. type: 'text' | 'vision'
async function route(type, payload) {
  const order = PRIORITY[type];
  if (!order) throw new Error(`Unknown request type: ${type}`);

  const attemptedProviders = [];

  for (const provider of order) {
    attemptedProviders.push(provider);
    try {
      const result = await tryProvider(provider, type, payload);
      keyManager.recordAnswer(type, provider, result.model);
      return { provider, model: result.model, text: result.text };
    } catch (err) {
      if (err instanceof ProviderExhaustedError) continue; // next provider in priority order
      throw err; // genuinely unexpected error -- don't swallow it
    }
  }

  throw new AllProvidersExhaustedError(
    `All providers exhausted for type "${type}": tried ${attemptedProviders.join(' -> ')}`
  );
}

module.exports = { route, classifyError, ProviderExhaustedError, AllProvidersExhaustedError };
