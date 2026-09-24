// Resolves the actual start/end time for a fixed-time commitment already
// identified by the classifier (intent: fixed_commitment). Kept as its own
// step, separate from classification, so this prompt can stay narrowly
// focused on time resolution and carry the one rule that matters most:
// never invent a missing duration -- ask instead. See messageController.js.

const { route } = require('./ai/aiRouter');
const env = require('../config/env');

// A bare "YYYY-MM-DDTHH:mm:ss" (no zone offset) in env.timezone -- the same
// naive local-time convention used throughout the planner (dailyPlanner.js
// builds windows the same way), so a value parsed back with `new Date(...)`
// lines up with everything else the scheduler already does.
function currentLocalTimeString() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: env.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}`;
}

function buildSystemPrompt(currentTimeStr) {
  return `You extract a fixed-time commitment's start and end time from a message.
The current date/time is: ${currentTimeStr} (local time, no timezone conversion needed -- treat
this as "now").

Respond with ONLY a JSON object, no prose, no markdown fences:
{"start": "<local datetime, format YYYY-MM-DDTHH:mm:ss>" | null, "end": "<same format>" | null, "confidence": 0.0-1.0}

Resolve relative expressions ("tomorrow", "tonight", "in an hour", "around 11") against the
current date/time given above. Always return the year/month/day explicitly, even for "today".

start = the commitment's start time. If genuinely no start time is stated or implied anywhere
in the message, return null.

end = the commitment's end time. Set this ONLY if the message states or clearly implies a
duration or explicit end time (e.g. "for one hour", "until 3", "for 30 minutes", "from 2 to 3").
If no duration or end time is given, you MUST return null for end -- never guess or default to
any length, even a "typical" one. A null end is expected and correct; it tells the app to ask
the user directly instead of assuming.

confidence = how sure you are of the start time specifically. A missing/null end does not by
itself lower this.`;
}

async function extractCommitmentTime(text, currentTimeStr = currentLocalTimeString()) {
  try {
    const { provider, model, text: raw } = await route('text', {
      messages: [
        { role: 'system', content: buildSystemPrompt(currentTimeStr) },
        { role: 'user', content: text },
      ],
    });

    console.log(`[timeExtractor] answered by ${provider}/${model}:`, raw);

    const parsed = JSON.parse(raw.trim());
    if (typeof parsed.confidence !== 'number') {
      throw new Error('Malformed time extraction response');
    }
    return {
      start: parsed.start ? new Date(parsed.start) : null,
      end: parsed.end ? new Date(parsed.end) : null,
      confidence: parsed.confidence,
    };
  } catch (err) {
    console.error('[timeExtractor] AI call failed:', err.message);
    return { start: null, end: null, confidence: 0, error: err.message };
  }
}

const CONFIDENCE_THRESHOLD = 0.5;

module.exports = { extractCommitmentTime, currentLocalTimeString, CONFIDENCE_THRESHOLD };
