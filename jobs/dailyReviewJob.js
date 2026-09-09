const cron = require('node-cron');
const { runEveningReview } = require('../controllers/reviewController');

function scheduleDailyReview() {
  cron.schedule('0 20 * * *', async () => {
    await runEveningReview();
  });
}

module.exports = scheduleDailyReview;
