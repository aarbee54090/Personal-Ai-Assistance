const cron = require('node-cron');
const { runEveningReview } = require('../controllers/reviewController');
const env = require('../config/env');

// 20:00 local (env.timezone, not the server's clock).
function scheduleDailyReview() {
  cron.schedule(
    '0 20 * * *',
    () => runEveningReview().catch((err) => console.error('[dailyReviewJob] failed:', err.message)),
    { timezone: env.timezone }
  );
}

module.exports = scheduleDailyReview;
