const mongoose = require('mongoose');

// Single-user app, so one document (key: 'default'). Weights are learned
// from the feedback buttons and nudge the importance score; blocked
// topics/sources are hard filters.
const userNewsPreferenceSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'default', unique: true },
    categories: {
      ai: { type: Boolean, default: true },
      technology: { type: Boolean, default: true },
      politics: { type: Boolean, default: true },
      business: { type: Boolean, default: true },
    },
    blockedTopics: { type: [String], default: [] }, // subtopic names
    blockedSources: { type: [String], default: [] }, // source names
    topicWeights: { type: Map, of: Number, default: {} }, // subtopic -> -10..+10
    sourceWeights: { type: Map, of: Number, default: {} }, // source -> -5..+5
    digestEnabled: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('UserNewsPreference', userNewsPreferenceSchema);
