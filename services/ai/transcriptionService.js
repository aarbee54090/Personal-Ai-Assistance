// Speech-to-text via Groq's Whisper Large V3 Turbo. Uses the same key pool
// and health tracking (keyManager) as the rest of services/ai/, but calls
// Groq's audio endpoint directly rather than going through aiRouter's
// chat-completions routing -- multipart audio upload is a different enough
// request shape that forcing it through the text/vision abstraction isn't
// worth it for a single-provider capability.

const { providers } = require('./providerConfig');
const keyManager = require('./keyManager');

async function transcribeAudio(audioBuffer, filename = 'audio.webm') {
  const config = providers.groq.audio;
  const keyInfo = keyManager.getAvailableKey('groq', 'audio');

  if (!keyInfo) {
    throw new Error('No available Groq API key for transcription (all on cooldown/invalid, or none configured)');
  }

  const form = new FormData();
  form.append('file', new Blob([audioBuffer]), filename);
  form.append('model', config.models[0]);

  keyManager.recordRequest('groq', 'audio', keyInfo.index);

  const model = config.models[0];
  const started = Date.now();
  let res;
  try {
    res = await fetch(`${providers.groq.baseURL}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${keyInfo.key}` },
      body: form,
    });
  } catch (err) {
    keyManager.recordModelResult('groq', 'audio', model, { ok: false, err, ms: Date.now() - started });
    throw err;
  }
  keyManager.recordLimits('groq', 'audio', keyInfo.index, res.headers);

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(`[transcriptionService] Groq HTTP ${res.status}:`, body);
    const err = Object.assign(new Error(`Groq transcription failed: ${res.status} ${body}`), { status: res.status });
    if (res.status === 429) keyManager.markCooldown('groq', 'audio', keyInfo.index, err);
    else if (res.status === 401) keyManager.markInvalid('groq', 'audio', keyInfo.index, err);
    else keyManager.recordKeyError('groq', 'audio', keyInfo.index, err);
    keyManager.recordModelResult('groq', 'audio', model, { ok: false, err, ms: Date.now() - started });
    throw err;
  }

  keyManager.markHealthy('groq', 'audio', keyInfo.index);
  keyManager.recordModelResult('groq', 'audio', model, { ok: true, ms: Date.now() - started });
  keyManager.recordAnswer('audio', 'groq', model);
  const data = await res.json();
  return data.text;
}

module.exports = { transcribeAudio };
