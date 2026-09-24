const mongoose = require('mongoose');
const NewsArticle = require('../models/NewsArticle');
const NewsRun = require('../models/NewsRun');
const NewsSource = require('../models/NewsSource');
const { startRun, isRunning } = require('../services/news/newsPipeline');
const { applyFeedback, getPreferences } = require('../services/news/newsPersonalizer');
const { buildDigest, visibleFeedFilter, sendDailyDigest } = require('../services/news/newsDigest');
const { ensureDefaultSources } = require('../services/news/sourceManager');
const { upgradeResolution } = require('../services/news/imageSelector');
const { CATEGORIES, CATEGORY_KEYS } = require('../services/news/taxonomy');

const FEED_DAYS = 7;
const FEED_LIMIT = 60;

// The card shape the frontend (and Postman) sees.
function toCard(a) {
  return {
    id: a._id,
    title: a.headline || a.title,
    originalTitle: a.title,
    summary: a.summary || a.snippet.slice(0, 300),
    isAiSummary: !!a.summary,
    whyItMatters: a.whyItMatters,
    category: a.category,
    categoryLabel: a.category && CATEGORIES[a.category] ? CATEGORIES[a.category].label : null,
    categoryEmoji: a.category && CATEGORIES[a.category] ? CATEGORIES[a.category].emoji : null,
    subtopic: a.subtopic,
    contentType: a.contentType,
    tier: a.decision,
    importanceScore: a.scores ? a.scores.total : 0,
    scores: a.scores,
    publishedAt: a.publishedAt,
    sourceName: a.sourceName,
    sourceUrl: a.sourceHomepage,
    originalArticleUrl: a.link,
    alsoReportedBy: a.alsoReportedBy,
    imageUrls: (a.imageUrls || []).map(upgradeResolution),
    whySelected: a.whySelected,
    relatedGoal: a.relatedGoal,
    feedback: a.feedback,
    starred: a.starred,
  };
}

// ?view=feed (default) | maybe | saved   &category=ai|technology|politics|business
exports.getFeed = async (req, res, next) => {
  try {
    const { view = 'feed', category } = req.query;
    const since = new Date(Date.now() - FEED_DAYS * 24 * 60 * 60 * 1000);
    let filter;
    if (view === 'saved') {
      filter = { starred: true };
    } else {
      filter = await visibleFeedFilter({ publishedAt: { $gte: since } });
      if (view === 'maybe') filter.decision = 'maybe';
    }
    if (category) {
      if (!CATEGORY_KEYS.includes(category)) return res.status(400).json({ error: 'unknown category' });
      if (filter.category && filter.category.$in && !filter.category.$in.includes(category)) return res.json([]);
      filter.category = category;
    }
    const articles = await NewsArticle.find(filter).sort({ publishedAt: -1 }).limit(FEED_LIMIT);
    // Priority first, then newest.
    const tierRank = { priority: 0, show: 1, maybe: 2 };
    articles.sort((a, b) => (tierRank[a.decision] ?? 3) - (tierRank[b.decision] ?? 3) || b.publishedAt - a.publishedAt);
    res.json(articles.map(toCard));
  } catch (err) {
    next(err);
  }
};

exports.getDigest = async (req, res, next) => {
  try {
    res.json(await buildDigest(Number(req.query.hours) || 24));
  } catch (err) {
    next(err);
  }
};

// Latest run (the funnel) + whether one is in progress.
exports.getStatus = async (req, res, next) => {
  try {
    const [latest, lastDone] = await Promise.all([
      NewsRun.findOne().sort({ createdAt: -1 }),
      NewsRun.findOne({ status: 'done' }).sort({ createdAt: -1 }),
    ]);
    res.json({ running: isRunning(), latest, lastDone });
  } catch (err) {
    next(err);
  }
};

exports.refresh = async (req, res, next) => {
  try {
    const { started, run } = await startRun('manual');
    res.status(started ? 202 : 409).json({ started, run });
  } catch (err) {
    next(err);
  }
};

exports.sendDigestNow = async (req, res, next) => {
  try {
    const notification = await sendDailyDigest();
    res.json({ sent: !!notification, notification });
  } catch (err) {
    next(err);
  }
};

exports.feedback = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Story not found' });
    const article = await NewsArticle.findById(req.params.id);
    if (!article) return res.status(404).json({ error: 'Story not found' });
    const { action } = req.body;
    const { article: updated, prefs } = await applyFeedback(article, action);
    res.json({ story: toCard(updated), blockedTopics: prefs.blockedTopics, blockedSources: prefs.blockedSources });
  } catch (err) {
    next(err);
  }
};

exports.getPreferences = async (req, res, next) => {
  try {
    const prefs = await getPreferences();
    // flattenMaps: learned weights are Mongoose Maps, which would otherwise
    // serialize as {}.
    res.json({ ...prefs.toObject({ flattenMaps: true }), taxonomy: CATEGORIES });
  } catch (err) {
    next(err);
  }
};

// Accepts any of: categories {ai,technology,politics,business}, blockedTopics[],
// blockedSources[], digestEnabled.
exports.updatePreferences = async (req, res, next) => {
  try {
    const prefs = await getPreferences();
    const { categories, blockedTopics, blockedSources, digestEnabled } = req.body;
    if (categories) {
      for (const k of CATEGORY_KEYS) if (typeof categories[k] === 'boolean') prefs.categories[k] = categories[k];
    }
    if (Array.isArray(blockedTopics)) prefs.blockedTopics = blockedTopics.map(String);
    if (Array.isArray(blockedSources)) prefs.blockedSources = blockedSources.map(String);
    if (typeof digestEnabled === 'boolean') prefs.digestEnabled = digestEnabled;
    await prefs.save();
    res.json(prefs);
  } catch (err) {
    next(err);
  }
};

exports.listSources = async (req, res, next) => {
  try {
    await ensureDefaultSources();
    res.json(await NewsSource.find().sort({ category: 1, name: 1 }));
  } catch (err) {
    next(err);
  }
};

exports.updateSource = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Source not found' });
    if (typeof req.body.enabled !== 'boolean') return res.status(400).json({ error: 'enabled (boolean) is required' });
    const source = await NewsSource.findByIdAndUpdate(req.params.id, { enabled: req.body.enabled }, { new: true });
    if (!source) return res.status(404).json({ error: 'Source not found' });
    res.json(source);
  } catch (err) {
    next(err);
  }
};
