const scheduleDailyReview = require('./dailyReviewJob');
const scheduleWeeklyReview = require('./weeklyReviewJob');
const scheduleReminderCheck = require('./reminderCheckJob');

function initScheduler() {
  scheduleDailyReview();
  scheduleWeeklyReview();
  scheduleReminderCheck();
  console.log('Scheduler initialized (daily review, weekly review, reminder checks)');
}

module.exports = { initScheduler };
