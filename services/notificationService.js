// Notifications are stored in Mongo and fetched via GET /api/notifications.
// sessionId ties assistant_reply/clarification to one conversation;
// system-generated ones (reviews, reminders) use sessionId=null and show
// up in every session's feed.

const Notification = require('../models/Notification');
const templates = require('../utils/messageTemplates');

async function create(notification) {
  return Notification.create(notification);
}

async function sendMorningBrief({ capacityHours, topTask }) {
  return create({
    sessionId: null,
    type: 'morning',
    title: `You have ${capacityHours} hours today`,
    body: templates.morning(capacityHours, topTask.title),
    relatedTaskId: topTask._id,
    relatedGoalId: topTask.goalId || null,
  });
}

async function sendReminder(task) {
  return create({
    sessionId: null,
    type: 'reminder',
    title: task.title,
    body: templates.reminder(task.title),
    relatedTaskId: task._id,
    relatedGoalId: task.goalId || null,
  });
}

async function sendEveningReview({ completedCount, pendingCount }) {
  return create({
    sessionId: null,
    type: 'evening_review',
    title: 'Evening review',
    body: templates.evening(completedCount, pendingCount),
  });
}

async function sendProactiveCheckin(message) {
  return create({
    sessionId: null,
    type: 'proactive',
    title: 'Worth a look',
    body: templates.proactive(message),
  });
}

async function sendClarification(question, sessionId) {
  return create({
    sessionId,
    type: 'clarification',
    title: question,
    body: '',
  });
}

async function sendAssistantReply(reply, intent, sessionId) {
  return create({
    sessionId,
    type: 'assistant_reply',
    title: reply,
    body: `(classified as: ${intent})`,
  });
}

module.exports = {
  sendMorningBrief,
  sendReminder,
  sendEveningReview,
  sendProactiveCheckin,
  sendClarification,
  sendAssistantReply,
};
