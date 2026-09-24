const mongoose = require('mongoose');

// One story, after deduplication. Every collected story is stored --
// including discarded ones -- so the same story is never re-processed and
// "Why am I seeing this?" can show the full reasoning. Discarded stories
// expire after a few days; kept ones after a month; starred ones never.
const scoreSchema = new mongoose.Schema(
  {
    relevance: { type: Number, default: 0 }, // 0-25, AI
    impact: { type: Number, default: 0 }, // 0-25, AI
    novelty: { type: Number, default: 0 }, // 0-15, AI
    credibility: { type: Number, default: 0 }, // 0-20, source rating + multi-source bonus
    longTerm: { type: Number, default: 0 }, // 0-15, AI
    clickbait: { type: Number, default: 0 }, // penalty 0-10, AI
    lowInfo: { type: Number, default: 0 }, // penalty 0-10, AI
    repetition: { type: Number, default: 0 }, // penalty, rules
    personal: { type: Number, default: 0 }, // +/- from your feedback history
    total: { type: Number, default: 0 },
  },
  { _id: false }
);

const newsArticleSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    link: { type: String, required: true, unique: true },
    sourceName: { type: String, required: true },
    sourceHomepage: { type: String, default: '' },
    publishedAt: { type: Date, required: true },
    snippet: { type: String, default: '' },
    feedImageUrl: { type: String, default: null },
    titleTokens: { type: [String], default: [] },
    alsoReportedBy: { type: [{ sourceName: String, link: String, _id: false }], default: [] },

    decision: {
      type: String,
      enum: ['pending', 'discard', 'maybe', 'show', 'priority'],
      default: 'pending',
      index: true,
    },
    discardReason: { type: String, default: null },

    category: { type: String, default: null },
    subtopic: { type: String, default: null },
    contentType: { type: String, default: null },
    relatedGoal: { type: String, default: null },
    aiReason: { type: String, default: null },
    scores: { type: scoreSchema, default: () => ({}) },

    headline: { type: String, default: null }, // de-clickbaited title; `title` keeps the original
    summary: { type: String, default: null },
    whyItMatters: { type: String, default: null },
    imageUrls: { type: [String], default: [] },
    whySelected: { type: [String], default: [] },

    feedback: { type: String, enum: ['useful', 'not_useful', null], default: null },
    starred: { type: Boolean, default: false },
    hidden: { type: Boolean, default: false },

    runId: { type: mongoose.Schema.Types.ObjectId, ref: 'NewsRun', default: null },
    processedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);

newsArticleSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
newsArticleSchema.index({ publishedAt: -1 });

module.exports = mongoose.model('NewsArticle', newsArticleSchema);
