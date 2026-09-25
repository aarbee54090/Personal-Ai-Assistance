const mongoose = require('mongoose');
const { WORKSPACES, DEFAULT_WORKSPACE } = require('../utils/workspace');

// Weight is stored as the label; numeric value (High=3, Medium=2, Low=1)
// is derived in the priority engine, not stored redundantly.
const goalSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    workspace: { type: String, enum: WORKSPACES, default: DEFAULT_WORKSPACE },
    definitionOfDone: { type: String, default: '' },
    weight: { type: String, enum: ['High', 'Medium', 'Low'], required: true },
    status: {
      type: String,
      enum: ['active', 'completed', 'paused', 'retired'],
      default: 'active',
    },
    timeframeStart: { type: Date, default: Date.now },
    timeframeEnd: { type: Date },
    lastTouchedAt: { type: Date, default: Date.now }, // for staleness detection
    source: { type: String, enum: ['explicit', 'emergent'], default: 'explicit' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Goal', goalSchema);
