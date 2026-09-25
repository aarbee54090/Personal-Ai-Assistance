const { route } = require('../ai/aiRouter');

// The news pipeline makes a handful of larger AI calls in the background.
// The free Groq tier allows ~8000 tokens/minute, shared with chat -- so
// calls are spaced out, and a chat message never has to compete with a
// burst of news processing.
const MIN_GAP_MS = 25000;
let lastCallAt = 0;

async function waitForSlot() {
  const wait = lastCallAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAt = Date.now();
}

function tryParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// {'a':'b'} -> {"a":"b"}: only quotes next to JSON punctuation are swapped,
// so apostrophes inside words ("Trump's") are left alone.
function singleToDoubleQuotes(s) {
  return s.replace(/([{,:\[]\s*)'/g, '$1"').replace(/'(\s*[:,}\]])/g, '"$1');
}

// Models sometimes wrap JSON in ```json fences, add a sentence around it,
// or break one object (an unescaped quote in a reason). The per-object
// salvage means one bad story costs that story, not its whole batch.
function extractJson(raw) {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(text);
  } catch (firstErr) {
    const start = text.search(/[[{]/);
    const end = Math.max(text.lastIndexOf(']'), text.lastIndexOf('}'));
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        /* fall through to per-object salvage */
      }
    }
    const salvaged = [];
    for (const chunk of text.match(/\{[^{}]*\}/g) || []) {
      const parsed = tryParse(chunk) || tryParse(singleToDoubleQuotes(chunk));
      if (parsed) salvaged.push(parsed);
      else console.warn('[news:aiJson] dropped malformed object:', chunk.slice(0, 300));
    }
    if (salvaged.length) return salvaged;
    throw new Error(`No JSON found in AI response: ${firstErr.message}`);
  }
}

async function askJson(systemPrompt, userPrompt, label) {
  await waitForSlot();
  const { provider, model, text } = await route('text', {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  });
  console.log(`[news:${label}] answered by ${provider}/${model} (${text.length} chars)`);
  return extractJson(text);
}

module.exports = { askJson, extractJson };
