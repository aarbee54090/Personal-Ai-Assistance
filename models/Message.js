const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, index: true },
    channel: { type: String, enum: ['whatsapp', 'web'], default: 'web' },
    rawText: { type: String, required: true },
    intent: {
      type: String,
      enum: [
        'status_update',
        'interruption',
        'new_thought',
        'reschedule',
        'fixed_commitment',
        'recurring_task',
        'delete_task',
        'plan_day',
        'note',
        'finance',
        'news',
        'question',
        'unclear',
      ],
      default: 'unclear',
    },
    confidence: { type: Number, default: null },
    relatedTaskId: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', default: null },
    relatedGoalId: { type: mongoose.Schema.Types.ObjectId, ref: 'Goal', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Message', messageSchema);
