const { jaccard } = require('./newsDeduplicator');
const { CATEGORIES } = require('./taxonomy');
const { tierFor } = require('./newsFilter');

// Importance = Relevance + Impact + Novelty + Credibility + Long-term
//            - Clickbait - Low information - Repetition  (+/- your feedback)
//
// Relevance/impact/novelty/long-term/clickbait/low-info come from the AI;
// credibility, repetition and the personal adjustment are pure rules, so a
// single over-excited AI rating can't push a story through on its own.

const REPEAT_THRESHOLD = 0.3; // looser than "same story": catches follow-ups
const REPEAT_PENALTY = 10;

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function scoreStory(item, rating, prefs, recentShown) {
  const corroboration = Math.min(4, (item.alsoReportedBy || []).length * 2);
  const credibility = clamp(item.credibility + corroboration, 0, 20);

  const repeatOf = recentShown.find((a) => jaccard(a.titleTokens, item.titleTokens) >= REPEAT_THRESHOLD);
  const repetition = repeatOf ? REPEAT_PENALTY : 0;

  const topicWeight = rating.subtopic ? prefs.topicWeights.get(rating.subtopic) || 0 : 0;
  const sourceWeight = prefs.sourceWeights.get(item.sourceName) || 0;
  const personal = clamp(topicWeight + sourceWeight, -15, 15);

  const raw =
    rating.relevance + rating.impact + rating.novelty + credibility + rating.longTerm -
    rating.clickbait - rating.lowInfo - repetition + personal;
  const total = clamp(Math.round(raw), 0, 100);

  const scores = {
    relevance: rating.relevance,
    impact: rating.impact,
    novelty: rating.novelty,
    credibility,
    longTerm: rating.longTerm,
    clickbait: rating.clickbait,
    lowInfo: rating.lowInfo,
    repetition,
    personal,
    total,
  };

  // Hard filters override the score entirely.
  let decision = tierFor(total);
  let discardReason = decision === 'discard' ? `Score ${total} is below the 60 threshold` : null;
  if (rating.category === 'other') {
    decision = 'discard';
    discardReason = 'Outside your four interest areas';
  } else if (!prefs.categories[rating.category]) {
    decision = 'discard';
    discardReason = `You turned off ${CATEGORIES[rating.category].label}`;
  } else if (rating.subtopic && prefs.blockedTopics.includes(rating.subtopic)) {
    decision = 'discard';
    discardReason = `You blocked "${rating.subtopic}"`;
  }

  return { scores, decision, discardReason, whySelected: explain(item, rating, scores, repeatOf) };
}

// The "Why am I seeing this?" list -- every line is derived from an actual
// input to the score, not generated prose.
function explain(item, rating, scores, repeatOf) {
  const reasons = [];
  if (rating.category !== 'other') {
    reasons.push(`Matches your ${CATEGORIES[rating.category].label} interest — ${rating.subtopic}`);
  }
  if (rating.relatedGoal) reasons.push(`Relevant to your goal "${rating.relatedGoal}"`);
  if (scores.impact >= 20) reasons.push('Major real-world impact');
  else if (scores.impact >= 15) reasons.push('Notable real-world impact');
  if (scores.longTerm >= 11) reasons.push('Likely to matter long-term');
  const reporters = (item.alsoReportedBy || []).length + 1;
  if (reporters >= 2) reasons.push(`Reported by ${reporters} independent sources`);
  if (item.isOfficial) reasons.push(`Official announcement from ${item.sourceName}`);
  else if (item.credibility >= 17) reasons.push(`${item.sourceName} is a highly credible source`);
  if (scores.personal > 0) reasons.push("You've found similar stories useful before");
  if (scores.personal < 0) reasons.push('Ranked lower: you marked similar stories not useful');
  reasons.push(repeatOf ? 'Similar to a story shown recently (ranked lower)' : 'Not previously shown');
  if (rating.reason) reasons.push(`AI assessment: ${rating.reason}`);
  return reasons;
}

module.exports = { scoreStory };
