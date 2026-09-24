const NewsArticle = require('../../models/NewsArticle');
const NewsRun = require('../../models/NewsRun');
const Goal = require('../../models/Goal');
const { ensureDefaultSources, getEnabledSources } = require('./sourceManager');
const { collectAll } = require('./newsCollector');
const { deduplicate } = require('./newsDeduplicator');
const { preFilter, pickCandidates, MAX_SHOWN_PER_RUN } = require('./newsFilter');
const { rateStories } = require('./relevanceEngine');
const { scoreStory } = require('./importanceEngine');
const { summarizeStories } = require('./newsSummarizer');
const { selectImages } = require('./imageSelector');
const { getPreferences } = require('./newsPersonalizer');
const { CATEGORY_KEYS } = require('./taxonomy');
const { firstSentences } = require('./text');

// Collect -> dedupe -> rule filter -> cap -> AI rate -> score/tier ->
// summarize (kept only) -> images (kept only) -> store.
//
// Runs in the background; only one run at a time. Stories the AI couldn't
// rate (provider down / rate-limited) are NOT stored, so the next run picks
// them up again instead of silently losing them.

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRY_DAYS = { discard: 3, maybe: 7, show: 30, priority: 30 };
const RECENT_SHOWN_DAYS = 3;

let activeRun = null;

// Goals created through chat sometimes embed a long description in the
// title ("X Description: ..."); only the short name is useful to the AI.
function shortGoalTitle(title) {
  return String(title).split(/\s+Description:/i)[0].trim().slice(0, 80);
}

function fallbackSummary(snippet) {
  return firstSentences(snippet, 2).slice(0, 400);
}

function toDoc(item, extra) {
  return {
    title: item.title,
    link: item.link,
    sourceName: item.sourceName,
    sourceHomepage: item.sourceHomepage,
    publishedAt: item.publishedAt,
    snippet: item.snippet,
    feedImageUrl: item.feedImageUrl,
    titleTokens: item.titleTokens,
    alsoReportedBy: item.alsoReportedBy || [],
    processedAt: new Date(),
    expiresAt: new Date(Date.now() + EXPIRY_DAYS[extra.decision] * DAY_MS),
    ...extra,
  };
}

// insertMany with ordered:false skips links that were stored in the
// meantime instead of failing the whole batch.
async function storeAll(docs) {
  if (!docs.length) return;
  try {
    await NewsArticle.insertMany(docs, { ordered: false });
  } catch (err) {
    if (err.code !== 11000 && !(err.writeErrors || []).every((e) => e.code === 11000)) throw err;
  }
}

async function execute(run) {
  const stats = { aiCalls: 0, aiFailures: 0 };
  const setStep = async (step) => {
    run.step = step;
    run.aiCalls = stats.aiCalls;
    run.aiFailures = stats.aiFailures;
    await run.save();
  };

  await ensureDefaultSources();
  const prefs = await getPreferences();
  const goals = await Goal.find({ status: 'active' });
  const goalTitles = goals.map((g) => shortGoalTitle(g.title));

  // 1. Collect
  await setStep('collecting');
  const sources = await getEnabledSources(prefs.blockedSources);
  const { items, errors } = await collectAll(sources);
  run.counts.collected = items.length;
  run.sourceErrors = errors;

  // 2. Deduplicate
  await setStep('deduplicating');
  const { fresh, counts } = await deduplicate(items);
  run.counts.alreadySeen = counts.alreadySeen;
  run.counts.duplicates = counts.duplicates;

  // 3. Rule filter
  const passed = [];
  const ruleRejected = [];
  for (const item of fresh) {
    const reason = preFilter(item, prefs);
    if (reason) ruleRejected.push(toDoc(item, { decision: 'discard', discardReason: reason, runId: run._id }));
    else passed.push(item);
  }
  await storeAll(ruleRejected);
  run.counts.ruleFiltered = ruleRejected.length;

  // 4. Cap what reaches the AI. Over-cap stories aren't stored, so they
  //    get another chance next run while still fresh.
  const { candidates, overCap } = pickCandidates(passed, prefs);
  run.counts.overCap = overCap.length;

  // 5. AI relevance ratings + rule-based importance score
  await setStep('scoring');
  const likedTopics = [...prefs.topicWeights.entries()].filter(([, w]) => w > 0).map(([t]) => t);
  const enabledCategories = CATEGORY_KEYS.filter((k) => prefs.categories[k]);
  const ratings = await rateStories(candidates, { goalTitles, likedTopics, enabledCategories }, stats);

  const recentShown = await NewsArticle.find({
    decision: { $in: ['show', 'priority'] },
    processedAt: { $gte: new Date(Date.now() - RECENT_SHOWN_DAYS * DAY_MS) },
  }).select('titleTokens');

  const scored = [];
  candidates.forEach((item, idx) => {
    const rating = ratings[idx];
    if (!rating) return; // AI failed for this batch -> retry next run
    scored.push({ item, rating, ...scoreStory(item, rating, prefs, recentShown) });
  });
  run.counts.scored = scored.length;

  // 6. Strong filter: at most MAX_SHOWN_PER_RUN reach the feed per run.
  const kept = scored.filter((s) => s.decision === 'show' || s.decision === 'priority');
  kept.sort((a, b) => b.scores.total - a.scores.total);
  kept.slice(MAX_SHOWN_PER_RUN).forEach((s) => {
    s.decision = 'maybe';
    s.whySelected.push(`Moved to Maybe: only the top ${MAX_SHOWN_PER_RUN} stories per update are shown`);
  });
  const shown = kept.slice(0, MAX_SHOWN_PER_RUN);

  // 7. Summaries + images, only for what's actually shown
  await setStep('summarizing');
  const summaries = await summarizeStories(
    shown.map((s) => ({ ...s.item, contentType: s.rating.contentType })),
    goalTitles,
    stats
  );
  await setStep('selecting images');
  const images = await Promise.all(shown.map((s) => selectImages(s.item)));

  const docs = scored.map((s) => {
    const shownIdx = shown.indexOf(s);
    const summary = shownIdx >= 0 ? summaries[shownIdx] : null;
    return toDoc(s.item, {
      decision: s.decision,
      discardReason: s.discardReason,
      category: s.rating.category,
      subtopic: s.rating.subtopic,
      contentType: s.item.isOfficial ? 'official_statement' : s.rating.contentType,
      relatedGoal: s.rating.relatedGoal,
      aiReason: s.rating.reason,
      scores: s.scores,
      whySelected: s.whySelected,
      headline: summary ? summary.headline : null,
      summary: shownIdx >= 0 ? (summary ? summary.summary : fallbackSummary(s.item.snippet) || null) : null,
      whyItMatters: summary ? summary.whyItMatters : null,
      imageUrls: shownIdx >= 0 ? images[shownIdx] : [],
      runId: run._id,
    });
  });
  await storeAll(docs);

  run.counts.discarded = ruleRejected.length + scored.filter((s) => s.decision === 'discard').length;
  run.counts.maybe = scored.filter((s) => s.decision === 'maybe').length;
  run.counts.show = shown.filter((s) => s.decision === 'show').length;
  run.counts.priority = shown.filter((s) => s.decision === 'priority').length;
  run.status = 'done';
  run.finishedAt = new Date();
  await setStep('done');
}

// Starts a run in the background. Returns immediately.
async function startRun(trigger) {
  if (activeRun) return { started: false, run: activeRun };
  const run = await NewsRun.create({ trigger });
  activeRun = run;
  execute(run)
    .catch(async (err) => {
      console.error('[newsPipeline] run failed:', err);
      run.status = 'failed';
      run.error = err.message;
      run.finishedAt = new Date();
      await run.save().catch(() => {});
    })
    .finally(() => {
      activeRun = null;
    });
  return { started: true, run };
}

function isRunning() {
  return !!activeRun;
}

module.exports = { startRun, isRunning, shortGoalTitle };
