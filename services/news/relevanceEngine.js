const { askJson } = require('./aiJson');
const { CATEGORIES, CATEGORY_KEYS, CONTENT_TYPES } = require('./taxonomy');

// AI classification + the judgement parts of the score. The AI only rates;
// the actual KEEP/DISCARD decision is made by importanceEngine + newsFilter
// in code, combining these ratings with source credibility, corroboration,
// repetition and your feedback history.

// Small batches: the smaller fallback model sometimes stops mid-answer on
// long outputs, and a shorter answer both fails less and loses less.
const BATCH_SIZE = 6;

const taxonomyText = CATEGORY_KEYS.map((k) => `- ${k}: ${CATEGORIES[k].subtopics.join('; ')}`).join('\n');

const SYSTEM_PROMPT = `You are the relevance filter of a personal intelligence feed. The reader is busy and
only wants information worth 30 seconds of their time. Be strict: most news is NOT worth it.

Categories and subtopics:
${taxonomyText}

For EACH story, rate it and respond with ONLY a JSON array (no prose, no markdown), one object per story:
[{"i": <story number>, "category": "ai" | "technology" | "politics" | "business" | "other",
  "subtopic": "<one subtopic copied exactly from the list for that category, or null for other>",
  "relevance": 0-25, "impact": 0-25, "novelty": 0-15, "longTerm": 0-15,
  "clickbait": 0-10, "lowInfo": 0-10,
  "contentType": "reported_fact" | "official_statement" | "analysis" | "opinion",
  "relatedGoal": "<exact title of one of the reader's goals ONLY if this story directly changes how they would work on it (e.g. a goal about building websites and a story about a major web framework change); broad personal goals like 'be a better person' never count; otherwise null>",
  "reason": "<max 12 words: the single most important reason this matters, or why it doesn't>"}]

Scoring guidance:
- category "other": sports, celebrity, entertainment, lifestyle, local crime, weather, human-interest -- anything
  outside the four categories. Rate it low; it will be discarded.
- relevance: fit with the reader's interests and goals (25 = squarely on a subtopic they care about).
- impact: real-world consequence (25 = affects many people/companies/markets or changes an industry; a minor
  product update or a single-company PR item is 5-10).
- novelty: genuinely new information (15 = first report of something new; incremental follow-ups, recaps,
  explainers of old news are low).
- longTerm: will this still matter in 6 months? (15 = structural shift; a daily market move is low).
- clickbait: penalty for sensational/vague headlines that hide the actual information.
- lowInfo: penalty when the text gives little concrete information (teasers, opinion without facts, lists).
- contentType: official_statement = the organization announcing something itself; reported_fact = journalism
  reporting events; analysis = explaining/interpreting; opinion = columns, commentary, editorials.
Never invent facts beyond the text given. Return one object for every story number.
Output must be standard JSON with double-quoted keys and strings. Inside the "reason" text itself, avoid
quotation marks entirely.`;

function buildUserPrompt(batch, context) {
  const stories = batch
    .map(
      (s, idx) =>
        `Story ${idx + 1}\nSource: ${s.sourceName}${s.isOfficial ? ' (official company source)' : ''}\nTitle: ${s.title}\nText: ${s.snippet.slice(0, 350) || '(no text)'}`
    )
    .join('\n\n');
  return `Reader's enabled categories: ${context.enabledCategories.join(', ')}
Reader's current goals: ${context.goalTitles.length ? context.goalTitles.map((g) => `"${g}"`).join(', ') : '(none)'}
Subtopics the reader liked before: ${context.likedTopics.length ? context.likedTopics.join(', ') : '(no history yet)'}

${stories}`;
}

function clamp(n, max) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : 0;
}

function sanitize(rating, goalTitles) {
  const category = CATEGORY_KEYS.includes(rating.category) ? rating.category : 'other';
  const subtopics = category === 'other' ? [] : CATEGORIES[category].subtopics;
  const subtopic = subtopics.find((s) => s.toLowerCase() === String(rating.subtopic || '').toLowerCase()) || null;
  const relatedGoal = goalTitles.find((g) => g === rating.relatedGoal) || null;
  return {
    category,
    subtopic: subtopic || (subtopics.length ? subtopics[0] : null),
    relevance: clamp(rating.relevance, 25),
    impact: clamp(rating.impact, 25),
    novelty: clamp(rating.novelty, 15),
    longTerm: clamp(rating.longTerm, 15),
    clickbait: clamp(rating.clickbait, 10),
    lowInfo: clamp(rating.lowInfo, 10),
    contentType: CONTENT_TYPES.includes(rating.contentType) ? rating.contentType : 'reported_fact',
    relatedGoal,
    reason: String(rating.reason || '').slice(0, 140),
  };
}

// Returns ratings aligned with `items` (null where the AI failed for that
// batch -- those stories stay 'pending' and are retried next run).
async function rateStories(items, context, stats) {
  const ratings = new Array(items.length).fill(null);
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    const batch = items.slice(start, start + BATCH_SIZE);
    try {
      stats.aiCalls += 1;
      const result = await askJson(SYSTEM_PROMPT, buildUserPrompt(batch, context), 'relevance');
      const list = Array.isArray(result) ? result : result.stories || [];
      for (const r of list) {
        const idx = Number(r.i) - 1;
        if (idx >= 0 && idx < batch.length) ratings[start + idx] = sanitize(r, context.goalTitles);
      }
    } catch (err) {
      stats.aiFailures += 1;
      console.error('[news:relevance] batch failed:', err.message);
    }
  }
  return ratings;
}

module.exports = { rateStories };
