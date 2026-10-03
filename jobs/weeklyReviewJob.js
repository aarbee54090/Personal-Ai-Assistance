const cron = require('node-cron');
const { runWeeklyReview } = require('../controllers/reviewController');
const env = require('../config/env');

// Contextual, roughly every N days since the last review -- not a fixed
// calendar slot (design doc Section 12). Checked daily; only fires once
// the interval has actually elapsed.
let lastRunAt = null;

function scheduleWeeklyReview() {
  cron.schedule(
    '0 18 * * *',
    async () => {
      const dueForReview =
        !lastRunAt ||
        Date.now() - lastRunAt > env.weeklyReviewIntervalDays * 24 * 60 * 60 * 1000;

      if (dueForReview) {
        await runWeeklyReview().catch((err) => console.error('[weeklyReviewJob] failed:', err.message));
        lastRunAt = Date.now();
      }
    },
    { timezone: env.timezone }
  );
}

module.exports = scheduleWeeklyReview;
