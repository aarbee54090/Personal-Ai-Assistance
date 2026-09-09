const Task = require('../models/Task');
const Goal = require('../models/Goal');
const Pattern = require('../models/Pattern');
const { sendEveningReview, sendProactiveCheckin } = require('../services/notificationService');
const { checkStaleGoals } = require('../services/patternObserver');

// Daily evening review -- design doc Section 6 (silence backstop) + Section 9.
// Delivered as a Notification now instead of a WhatsApp message.
exports.runEveningReview = async () => {
  const completedCount = await Task.countDocuments({
    status: 'done',
    updatedAt: { $gte: startOfToday() },
  });
  const pendingCount = await Task.countDocuments({ status: 'pending' });

  return sendEveningReview({ completedCount, pendingCount });
};

// Weekly review -- design doc Section 12. Batches everything non-urgent
// into a single consolidated notification instead of separate nags.
exports.runWeeklyReview = async () => {
  const activeGoals = await Goal.find({ status: 'active' });
  const staleGoals = await checkStaleGoals();
  const unsurfacedPatterns = await Pattern.find({ surfaced: false });

  const lines = [];

  for (const goal of activeGoals) {
    const completed = await Task.countDocuments({ goalId: goal._id, status: 'done' });
    const pending = await Task.countDocuments({ goalId: goal._id, status: 'pending' });
    lines.push(`${goal.title}: ${completed} done, ${pending} pending`);
  }

  if (staleGoals.length) {
    lines.push('');
    lines.push('Untouched for 3+ weeks:');
    staleGoals.forEach((g) => lines.push(`- ${g.title} — still ${g.weight} priority?`));
  }

  if (unsurfacedPatterns.length) {
    lines.push('');
    lines.push(`${unsurfacedPatterns.length} pattern(s) worth a look.`);
  }

  await sendProactiveCheckin(lines.join('\n'));
  await Pattern.updateMany({ surfaced: false }, { $set: { surfaced: true } });
};

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
