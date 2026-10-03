const scheduleDailyReview = require('./dailyReviewJob');
const scheduleWeeklyReview = require('./weeklyReviewJob');
const scheduleReminderCheck = require('./reminderCheckJob');
const scheduleNews = require('./newsJob');

function initScheduler() {
  scheduleDailyReview();
  scheduleWeeklyReview();
  scheduleReminderCheck();
  scheduleNews();
  console.log('Scheduler initialized (daily review, weekly review, reminder checks, news)');
}

module.exports = { initScheduler };
