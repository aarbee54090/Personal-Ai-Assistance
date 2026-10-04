// Thin per-provider request layer. aiRouter.js doesn't know or care about
// each provider's exact request/response shape -- it just calls
// callProvider(provider, type, key, model, payload) and gets raw text back
// (or a thrown error with a .status set, so aiRouter can classify it).
//
// payload shape expected by callers:
//   text:   { messages: [{ role, content }, ...] }
//   vision: { messages: [...], imageUrl: 'https://...' or a data URI }
//
// onHeaders (optional) gets every response's headers, failed ones too --
// that's where providers say how much of their rate limit is left.

const { providers } = require('./providerConfig');

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function callOpenAIStyle(provider, key, model, payload, onHeaders) {
  const config = providers[provider];
  const res = await fetch(`${config.baseURL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: payload.messages,
    }),
  });
  if (onHeaders) onHeaders(res.headers);

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(`[providerAdapters] ${provider} (${model}) HTTP ${res.status}:`, body);
    throw httpError(`${provider} (${model}) request failed: ${body}`, res.status);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw httpError(`${provider} (${model}) returned no content`, 422);
  if (data?.choices?.[0]?.finish_reason === 'length') {
    console.warn(`[providerAdapters] ${provider} (${model}) reply was cut off at the output token limit`);
  }
  return text;
}

async function callOpenAIStyleVision(provider, key, model, payload, onHeaders) {
  const config = providers[provider];
  const messages = payload.messages.map((m, i) => {
    if (i !== payload.messages.length - 1) return m;
    // Attach the image to the final user message, OpenAI vision content shape.
    return {
      role: m.role,
      content: [
        { type: 'text', text: m.content },
        { type: 'image_url', image_url: { url: payload.imageUrl } },
      ],
    };
  });

  const res = await fetch(`${config.baseURL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model, messages }),
  });
  if (onHeaders) onHeaders(res.headers);

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw httpError(`${provider} (${model}) vision request failed: ${body}`, res.status);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw httpError(`${provider} (${model}) returned no content`, 422);
  return text;
}

async function callCloudflareWorkersAI(type, key, model, payload, onHeaders) {
  const config = providers.cloudflare;
  const url = `${config.baseURL}/${model}`;

  const body =
    type === 'vision'
      ? {
          messages: payload.messages,
          image: payload.imageBytesArray, // Cloudflare expects raw pixel/byte array, not a URL
        }
      : { messages: payload.messages };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (onHeaders) onHeaders(res.headers);

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw httpError(`cloudflare (${model}) request failed: ${errBody}`, res.status);
  }

  const data = await res.json();
  const text = data?.result?.response;
  if (!text) throw httpError(`cloudflare (${model}) returned no content`, 422);
  return text;
}

// Single dispatch point used by aiRouter.js.
async function callProvider(provider, type, key, model, payload, onHeaders) {
  const config = providers[provider];

  if (config.apiStyle === 'cloudflare-workers-ai') {
    return callCloudflareWorkersAI(type, key, model, payload, onHeaders);
  }

  // openai-chat style (groq, openrouter, nvidia, tokenrouter)
  if (type === 'vision') {
    return callOpenAIStyleVision(provider, key, model, payload, onHeaders);
  }
  return callOpenAIStyle(provider, key, model, payload, onHeaders);
}

module.exports = callProvider;
