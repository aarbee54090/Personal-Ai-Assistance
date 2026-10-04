const mongoose = require('mongoose');

// One stretch of timer on a task, written when the timer stops -- paused by
// hand or by starting another task ('paused'), or because the task was
// completed ('completed'), postponed ('postponed'), or skipped or deleted
// ('stopped'; also what older records called a pause). Completing a task
// with no timer running also writes a 'completed' entry with 0 seconds, so
// the record shows every completion. The title and kind are copied in, so
// the record survives the task being renamed or deleted.
const OUTCOMES = ['stopped', 'paused', 'completed', 'postponed'];

const timeLogSchema = new mongoose.Schema(
  {
    taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', default: null },
    title: { type: String, required: true },
    kind: { type: String, default: null },
    // 'YYYY-MM-DD' (local) the session started on -- what the record groups by.
    date: { type: String, required: true },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, required: true },
    seconds: { type: Number, required: true, min: 0 },
    outcome: { type: String, enum: OUTCOMES, required: true },
  },
  { timestamps: true }
);

timeLogSchema.index({ date: 1, startedAt: 1 });
timeLogSchema.index({ taskId: 1 });

module.exports = mongoose.model('TimeLog', timeLogSchema);
module.exports.OUTCOMES = OUTCOMES;
