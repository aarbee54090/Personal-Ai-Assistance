const mongoose = require('mongoose');

// sessionId is null for system-generated notifications (reviews, reminders)
// that aren't tied to a particular chat session -- those show up in every
// session's feed. assistant_reply/clarification always have a sessionId,
// since they're direct responses within one conversation.
const notificationSchema = new mongoose.Schema(
  {
    sessionId: { type: String, default: null, index: true },
    type: {
      type: String,
      enum: ['morning', 'reminder', 'evening_review', 'weekly_review', 'proactive', 'clarification', 'assistant_reply', 'news_digest'],
      required: true,
    },
    title: { type: String, required: true },
    body: { type: String, default: '' },
    relatedTaskId: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', default: null },
    relatedGoalId: { type: mongoose.Schema.Types.ObjectId, ref: 'Goal', default: null },
    read: { type: Boolean, default: false },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Notification', notificationSchema);
