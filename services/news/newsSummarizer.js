const { askJson } = require('./aiJson');

// Summarizes only the stories that survived filtering (never the discarded
// ones), from the feed text only -- no facts beyond what the source said.

const BATCH_SIZE = 5;

const SYSTEM_PROMPT = `You write cards for a personal intelligence feed. Each card must be readable in 30 seconds.

For EACH story respond with ONLY a JSON array (no prose, no markdown), one object per story:
[{"i": <story number>, "headline": "<clear, specific headline, max 12 words, no clickbait>",
  "summary": "<2-3 short sentences, max 55 words: what happened, who, and the key number/detail>",
  "whyItMatters": "<one sentence, max 25 words, the concrete consequence for the reader>"}]

Rules:
- Use ONLY information in the given text. Never add facts, numbers, dates or quotes that aren't there.
- Attribute claims: "X said", "according to <source>". Keep official statements, reported facts and
  analysis/opinion clearly distinguished -- never present a claim or an opinion as established fact.
- Politics: neutral wording, no loaded adjectives, no taking sides.
- If the text is thin, write a shorter summary rather than padding it.
- Output must be standard JSON with double-quoted keys and strings. Inside your text, avoid quotation marks
  entirely (paraphrase quotes instead).`;

function buildUserPrompt(batch, goalTitles) {
  const stories = batch
    .map(
      (s, idx) =>
        `Story ${idx + 1} [${s.contentType}]\nSource: ${s.sourceName}\nTitle: ${s.title}\nText: ${s.snippet.slice(0, 900) || '(no text beyond title)'}`
    )
    .join('\n\n');
  return `Reader's goals (for "why it matters", only if genuinely relevant): ${goalTitles.length ? goalTitles.join('; ') : '(none)'}\n\n${stories}`;
}

async function summarizeStories(items, goalTitles, stats) {
  const out = new Array(items.length).fill(null);
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    const batch = items.slice(start, start + BATCH_SIZE);
    try {
      stats.aiCalls += 1;
      const result = await askJson(SYSTEM_PROMPT, buildUserPrompt(batch, goalTitles), 'summarize');
      const list = Array.isArray(result) ? result : result.stories || [];
      for (const r of list) {
        const idx = Number(r.i) - 1;
        if (idx >= 0 && idx < batch.length && r.summary) {
          out[start + idx] = {
            headline: String(r.headline || '').trim().slice(0, 160) || null,
            summary: String(r.summary).trim().slice(0, 600),
            whyItMatters: String(r.whyItMatters || '').trim().slice(0, 300) || null,
          };
        }
      }
    } catch (err) {
      stats.aiFailures += 1;
      console.error('[news:summarize] batch failed:', err.message);
    }
  }
  return out;
}

module.exports = { summarizeStories };
