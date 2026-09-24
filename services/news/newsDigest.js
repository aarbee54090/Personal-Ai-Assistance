const NewsArticle = require('../../models/NewsArticle');
const Notification = require('../../models/Notification');
const { getPreferences } = require('./newsPersonalizer');
const { isRunning } = require('./newsPipeline');
const { firstSentences } = require('./text');
const { CATEGORIES, CATEGORY_KEYS } = require('./taxonomy');

// The daily "YOUR DAILY INTELLIGENCE" briefing -- built purely from stories
// already selected by the pipeline (no extra AI call).

const WORDS_PER_MINUTE = 200;

// Stories currently visible in the feed: kept, not hidden, not blocked.
async function visibleFeedFilter(extra) {
  const prefs = await getPreferences();
  return {
    decision: { $in: ['show', 'priority'] },
    hidden: false,
    sourceName: { $nin: prefs.blockedSources },
    subtopic: { $nin: prefs.blockedTopics },
    category: { $in: CATEGORY_KEYS.filter((k) => prefs.categories[k]) },
    ...extra,
  };
}

async function buildDigest(sinceHours = 24) {
  const since = new Date(Date.now() - sinceHours * 60 * 60 * 1000);
  const articles = await NewsArticle.find(await visibleFeedFilter({ processedAt: { $gte: since } }));

  const byCategory = CATEGORY_KEYS.map((key) => ({
    key,
    label: CATEGORIES[key].label,
    emoji: CATEGORIES[key].emoji,
    count: articles.filter((a) => a.category === key).length,
    priority: articles.filter((a) => a.category === key && a.decision === 'priority').length,
  }));
  const words = articles.reduce(
    (sum, a) => sum + `${a.headline || a.title} ${a.summary || ''} ${a.whyItMatters || ''}`.split(/\s+/).length,
    0
  );
  return {
    since,
    total: articles.length,
    readMinutes: articles.length ? Math.max(1, Math.round(words / WORDS_PER_MINUTE)) : 0,
    byCategory,
  };
}

async function sendDailyDigest() {
  const prefs = await getPreferences();
  if (!prefs.digestEnabled) return null;
  const digest = await buildDigest(24);
  if (!digest.total) return null; // nothing worth a notification

  const lines = digest.byCategory
    .filter((c) => c.count)
    .map((c) => `${c.emoji} ${c.label} — ${c.count} important`);
  return Notification.create({
    sessionId: null,
    type: 'news_digest',
    title: 'Your daily intelligence',
    body: `YOUR DAILY INTELLIGENCE\n${lines.join('\n')}\n${digest.total} ${digest.total === 1 ? 'story' : 'stories'}. ~${digest.readMinutes} minute${digest.readMinutes === 1 ? '' : 's'} to read.`,
  });
}

// ---------- Spoken briefing (chat / voice "read the news") ----------
// Built only from stories already in the feed -- the classifier just says
// which category and how many; it never writes the news itself. Plain text
// with no emoji or links, because in voice mode this reply is read aloud.

const DEFAULT_BRIEFING_STORIES = 3;
const MAX_BRIEFING_STORIES = 5;
const TIER_RANK = { priority: 0, show: 1 };

async function buildNewsBriefing({ category, count } = {}) {
  const prefs = await getPreferences();
  const label = category ? CATEGORIES[category].label : null;
  if (category && !prefs.categories[category]) {
    return `You've turned off ${label} news. You can turn it back on in the Intelligence preferences.`;
  }

  const n = Math.max(1, Math.min(MAX_BRIEFING_STORIES, Number(count) || DEFAULT_BRIEFING_STORIES));
  const extra = category ? { category } : {};
  const hoursAgo = (h) => new Date(Date.now() - h * 60 * 60 * 1000);

  let period = 'from the last 24 hours';
  let articles = await NewsArticle.find(await visibleFeedFilter({ ...extra, publishedAt: { $gte: hoursAgo(24) } }));
  if (!articles.length) {
    period = 'from this week';
    articles = await NewsArticle.find(await visibleFeedFilter({ ...extra, publishedAt: { $gte: hoursAgo(24 * 7) } }));
  }
  if (!articles.length) {
    const updating = isRunning() ? ' An update is running right now — ask me again in a few minutes.' : '';
    return `There's nothing important in your ${label ? `${label} ` : ''}news right now.${updating}`;
  }

  articles.sort(
    (a, b) =>
      (TIER_RANK[a.decision] ?? 2) - (TIER_RANK[b.decision] ?? 2) ||
      (b.scores?.total || 0) - (a.scores?.total || 0) ||
      b.publishedAt - a.publishedAt
  );
  const picked = articles.slice(0, n);

  const intro =
    picked.length === 1
      ? `Here's your top ${label ? `${label} ` : ''}story ${period}.`
      : `Here are your top ${picked.length} ${label ? `${label} ` : ''}stories ${period}.`;
  const lines = picked.map((a, i) => {
    const tag = category ? '' : `${CATEGORIES[a.category] ? CATEGORIES[a.category].label : 'News'}: `;
    // No AI headline means the AI summary failed and `summary` is a raw cut
    // of the source text -- read the source text itself instead.
    const summary = firstSentences(a.headline && a.summary ? a.summary : a.snippet, 1);
    return `${i + 1}. ${tag}${a.headline || a.title}, from ${a.sourceName}. ${summary}`;
  });
  const rest = articles.length - picked.length;
  const outro = rest > 0 ? `\nThere ${rest === 1 ? 'is 1 more story' : `are ${rest} more stories`} on your Intelligence page.` : '';

  return `${intro}\n${lines.join('\n')}${outro}`;
}

module.exports = { buildDigest, sendDailyDigest, visibleFeedFilter, buildNewsBriefing };
