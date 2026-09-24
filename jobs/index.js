const scheduleDailyReview = require('./dailyReviewJob');
const scheduleWeeklyReview = require('./weeklyReviewJob');
const scheduleReminderCheck = require('./reminderCheckJob');
const scheduleRecurringTasks = require('./recurringTaskJob');
const scheduleNews = require('./newsJob');
const { generateTodaysInstances } = require('../services/recurrenceService');

function initScheduler() {
  scheduleDailyReview();
  scheduleWeeklyReview();
  scheduleReminderCheck();
  scheduleRecurringTasks();
  scheduleNews();
  // Also run once at boot -- a personal tool's server isn't guaranteed to be
  // up at 00:01, and this is idempotent (instanceDate) so it's safe to call
  // again before the cron fires later today.
  generateTodaysInstances().catch((err) => console.error('[recurrenceService] boot run failed:', err.message));
  console.log('Scheduler initialized (daily review, weekly review, reminder checks, recurring tasks, news)');
}

module.exports = { initScheduler };
