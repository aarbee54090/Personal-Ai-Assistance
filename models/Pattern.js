const mongoose = require('mongoose');

// Tracks candidate behavioral patterns (interruption streaks, reschedule
// streaks, contradiction between stated goal weight and actual behavior)
// before they're surfaced to the user. Nothing here changes state on its
// own -- it's only ever read by the pattern observer + weekly review.
const patternSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['interruption', 'reschedule', 'contradiction', 'stale_goal'],
      required: true,
    },
    goalId: { type: mongoose.Schema.Types.ObjectId, ref: 'Goal', default: null },
    taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', default: null },
    occurrences: { type: Number, default: 1 },
    windowStart: { type: Date, default: Date.now },
    surfaced: { type: Boolean, default: false },
    resolvedAction: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Pattern', patternSchema);
