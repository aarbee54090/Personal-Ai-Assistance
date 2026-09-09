const mongoose = require('mongoose');

const taskSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    // Standalone tasks (no goal) are allowed by design.
    goalId: { type: mongoose.Schema.Types.ObjectId, ref: 'Goal', default: null },
    impact: { type: Number, min: 1, max: 5, default: null },
    effort: { type: Number, default: null }, // rough size units or hours
    deadline: { type: Date, default: null },
    status: {
      type: String,
      enum: ['pending', 'done', 'skipped', 'deferred'],
      default: 'pending',
    },
    rescheduleCount: { type: Number, default: 0 },
    nudgeCountToday: { type: Number, default: 0 },
    lastNudgeAt: { type: Date, default: null },
    estimateSource: { type: String, enum: ['ai', 'user'], default: 'ai' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Task', taskSchema);
