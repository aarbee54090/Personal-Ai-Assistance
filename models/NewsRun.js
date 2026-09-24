const mongoose = require('mongoose');

// One pass of the pipeline. The counts are the funnel shown in the UI
// ("180 collected -> 40 duplicates -> ... -> 8 shown"), so the filtering
// is visible, not a black box.
const newsRunSchema = new mongoose.Schema(
  {
    trigger: { type: String, enum: ['schedule', 'manual', 'boot'], default: 'schedule' },
    status: { type: String, enum: ['running', 'done', 'failed'], default: 'running' },
    step: { type: String, default: 'starting' },
    error: { type: String, default: null },
    counts: {
      collected: { type: Number, default: 0 },
      alreadySeen: { type: Number, default: 0 },
      duplicates: { type: Number, default: 0 },
      ruleFiltered: { type: Number, default: 0 },
      overCap: { type: Number, default: 0 },
      scored: { type: Number, default: 0 },
      discarded: { type: Number, default: 0 },
      maybe: { type: Number, default: 0 },
      show: { type: Number, default: 0 },
      priority: { type: Number, default: 0 },
    },
    aiCalls: { type: Number, default: 0 },
    aiFailures: { type: Number, default: 0 },
    sourceErrors: { type: [String], default: [] },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('NewsRun', newsRunSchema);
