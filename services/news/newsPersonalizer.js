const UserNewsPreference = require('../../models/UserNewsPreference');

// The feedback loop. Each button nudges a learned weight for the story's
// subtopic and source; those weights shift future importance scores
// (importanceEngine). Blocks are hard filters instead of weights. Changing
// your mind (e.g. useful -> not useful) reverses the earlier nudge first,
// so repeated clicks can't pile up.

const FEEDBACK_DELTAS = {
  useful: { topic: 2, source: 1 },
  not_useful: { topic: -3, source: -1 },
  more_like_this: { topic: 5, source: 1 },
};
const TOPIC_LIMIT = 10;
const SOURCE_LIMIT = 5;

async function getPreferences() {
  return UserNewsPreference.findOneAndUpdate(
    { key: 'default' },
    { $setOnInsert: { key: 'default' } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

function nudge(map, key, delta, limit) {
  if (!key || !delta) return;
  const next = Math.max(-limit, Math.min(limit, (map.get(key) || 0) + delta));
  map.set(key, next);
}

function applyDelta(prefs, article, deltaName, sign) {
  const d = FEEDBACK_DELTAS[deltaName];
  if (!d) return;
  nudge(prefs.topicWeights, article.subtopic, d.topic * sign, TOPIC_LIMIT);
  nudge(prefs.sourceWeights, article.sourceName, d.source * sign, SOURCE_LIMIT);
}

// action: useful | not_useful | more_like_this | block_topic | block_source
async function applyFeedback(article, action) {
  const prefs = await getPreferences();

  if (action === 'useful' || action === 'not_useful') {
    if (article.feedback) applyDelta(prefs, article, article.feedback, -1); // undo previous vote
    if (article.feedback === action) {
      article.feedback = null; // clicking the same button again clears it
    } else {
      applyDelta(prefs, article, action, 1);
      article.feedback = action;
    }
  } else if (action === 'more_like_this') {
    applyDelta(prefs, article, 'more_like_this', article.starred ? -1 : 1);
    article.starred = !article.starred;
    // Saved stories never expire.
    article.expiresAt = article.starred ? null : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  } else if (action === 'block_topic') {
    if (article.subtopic && !prefs.blockedTopics.includes(article.subtopic)) prefs.blockedTopics.push(article.subtopic);
  } else if (action === 'block_source') {
    if (!prefs.blockedSources.includes(article.sourceName)) prefs.blockedSources.push(article.sourceName);
  } else {
    const err = new Error('Unknown feedback action');
    err.status = 400;
    throw err;
  }

  await Promise.all([prefs.save(), article.save()]);
  return { article, prefs };
}

module.exports = { getPreferences, applyFeedback };
