// Layer 1: the catalog.
//
// Each provider lists which models to try, how many keys/accounts it has
// (auto-detected from numbered env vars -- adding a key is just adding an
// env var, no code change needed), and its rate limits. Text and vision
// are configured completely separately: a provider can support one, both,
// or neither.

require('dotenv').config();

// Auto-detects PREFIX_1, PREFIX_2, PREFIX_3... as they appear. Falls back
// to a bare PREFIX var (no number) as a single key, so a provider still
// works with just one key defined the simple way.
function detectKeys(prefix) {
  const keys = [];
  let i = 1;
  while (process.env[`${prefix}_${i}`]) {
    keys.push(process.env[`${prefix}_${i}`]);
    i++;
  }
  if (keys.length === 0 && process.env[prefix]) {
    keys.push(process.env[prefix]);
  }
  return keys;
}

const providers = {
  groq: {
    name: 'groq',
    baseURL: 'https://api.groq.com/openai/v1',
    apiStyle: 'openai-chat',
    text: {
      keys: detectKeys('GROQ_API_KEY'),
      models: ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.6-27b'],
      rateLimit: { requestsPerMinute: 30, cooldownMs: 60_000 },
    },
    vision: null,
    // Speech-to-text. Not routed through the text/vision chat-completions
    // path -- transcriptionService.js calls Groq's audio endpoint directly,
    // but reuses this same key pool + keyManager for health tracking.
    audio: {
      keys: detectKeys('GROQ_API_KEY'),
      models: ['whisper-large-v3-turbo'],
      rateLimit: { requestsPerMinute: 20, cooldownMs: 60_000 },
    },
  },

  openrouter: {
    name: 'openrouter',
    baseURL: 'https://openrouter.ai/api/v1',
    apiStyle: 'openai-chat',
    text: {
      keys: detectKeys('OPENROUTER_API_KEY'),
      models: [
        'google/gemma-4-26b-a4b-it:free',
        'google/gemma-4-31b-it:free',
        'nvidia/nemotron-3-super-120b-a12b:free',
        'nvidia/nemotron-3.5-lightning:free',
        'poolside/laguna-s-2.1:free',
        'poolside/laguna-xs-2.1:free',
        'nvidia/nemotron-3-nano-30b-a3b:free',
        'dots-studio/dots-3-note-preview:free',
        'nvidia/nemotron-3-ultra-550b-a55b:free',
        'z-ai/glm-5.2:free',
        'cohere/north-mini-code:free',
        'inclusionai/ling-3.0-flash-fin:free',
        'thinkingmachines/inkling-small:free',
        'minimax/minimax-m3:free',
      ],
      rateLimit: { requestsPerMinute: 20, cooldownMs: 60_000 },
    },
    // Vision via OpenRouter -- not free-tier, uses OpenAI's model through
    // OpenRouter's routing. Keep an eye on cost if this gets hit often.
    vision: {
      keys: detectKeys('OPENROUTER_API_KEY'),
      models: ['openai/gpt-4o-mini'],
      rateLimit: { requestsPerMinute: 20, cooldownMs: 60_000 },
    },
  },

  nvidia: {
    name: 'nvidia',
    baseURL: 'https://integrate.api.nvidia.com/v1',
    apiStyle: 'openai-chat',
    text: {
      keys: detectKeys('NVIDIA_API_KEY'),
      // KNOWN ISSUE: both of these were confirmed dead in earlier testing
      // (410 Gone / 404) and haven't been replaced with working model IDs
      // yet. Left in deliberately -- the router will fail through them as
      // model-level errors (fast) and fall to Cloudflare. Swap these for
      // live NVIDIA text model IDs whenever you find working ones.
      models: ['meta/llama-3.1-8b-instruct', 'microsoft/phi-3-mini-128k-instruct'],
      rateLimit: { requestsPerMinute: 40, cooldownMs: 60_000 },
    },
    vision: {
      keys: detectKeys('NVIDIA_API_KEY'),
      models: [
        'nvidia/nemotron-nano-12b-v2-vl',
        'meta/llama-3.2-90b-vision-instruct',
        'meta/llama-3.2-11b-vision-instruct',
      ],
      rateLimit: { requestsPerMinute: 20, cooldownMs: 60_000 },
    },
  },

  cloudflare: {
    name: 'cloudflare',
    baseURL: `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID || ''}/ai/run`,
    apiStyle: 'cloudflare-workers-ai',
    text: {
      keys: detectKeys('CLOUDFLARE_API_KEY'),
      models: ['@cf/meta/llama-3.1-8b-instruct', '@cf/mistral/mistral-7b-instruct-v0.1'],
      rateLimit: { requestsPerMinute: 50, cooldownMs: 60_000 },
    },
    vision: {
      keys: detectKeys('CLOUDFLARE_API_KEY'),
      models: ['@cf/llava-hf/llava-1.5-7b-hf'],
      rateLimit: { requestsPerMinute: 20, cooldownMs: 60_000 },
    },
  },

  tokenrouter: {
    name: 'tokenrouter',
    baseURL: process.env.TOKENROUTER_BASE_URL || 'https://api.tokenrouter.io/v1',
    apiStyle: 'openai-chat',
    text: {
      keys: detectKeys('TOKENROUTER_API_KEY'),
      // KNOWN ISSUE: keys were confirmed at $0 credit last checked. Kept
      // as the absolute last-resort fallback -- expect key-level (401/429)
      // failures here until credit is topped up or new keys are added.
      models: [
        'deepseek/deepseek-v4-pro-0813-free',
        'qwen/qwen3.8-max-free',
        'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      ],
      rateLimit: { requestsPerMinute: 30, cooldownMs: 60_000 },
    },
    vision: null,
  },
};

// Fixed priority order per request type.
const PRIORITY = {
  text: ['groq', 'openrouter', 'nvidia', 'cloudflare', 'tokenrouter'],
  vision: ['nvidia', 'openrouter', 'cloudflare'],
};

// Quick visibility at startup: which provider/type combos actually have a
// key loaded from .env. Catches "forgot to copy .env to the new folder"
// or "wrong variable name" immediately, instead of only on first request.
function logKeyStatus() {
  console.log('[providerConfig] Key status:');
  for (const [name, provider] of Object.entries(providers)) {
    for (const type of ['text', 'vision', 'audio']) {
      const config = provider[type];
      if (!config) continue;
      const status = config.keys.length ? `${config.keys.length} key(s)` : 'NO KEYS CONFIGURED';
      console.log(`  ${name}/${type}: ${status}`);
    }
  }
}
logKeyStatus();

module.exports = { providers, PRIORITY, detectKeys };
