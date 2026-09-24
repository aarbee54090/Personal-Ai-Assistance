const cron = require('node-cron');
const NewsRun = require('../models/NewsRun');
const { startRun } = require('../services/news/newsPipeline');
const { sendDailyDigest } = require('../services/news/newsDigest');
const env = require('../config/env');

const STALE_AFTER_MS = 4 * 60 * 60 * 1000;
const BOOT_DELAY_MS = 30000;

// Pipeline every 4 hours (07:30 run lands just before the 08:00 digest),
// in the user's timezone rather than the server's.
function scheduleNews() {
  cron.schedule('30 3,7,11,15,19,23 * * *', () => startRun('schedule'), { timezone: env.timezone });
  cron.schedule(
    '0 8 * * *',
    () => sendDailyDigest().catch((err) => console.error('[newsJob] digest failed:', err.message)),
    { timezone: env.timezone }
  );

  // A personal server isn't always up at the scheduled times -- on boot,
  // catch up if the last successful run is old. Delayed so startup (and
  // any chat right after it) isn't competing with the first AI calls.
  setTimeout(async () => {
    try {
      const last = await NewsRun.findOne({ status: 'done' }).sort({ createdAt: -1 });
      if (!last || Date.now() - last.createdAt.getTime() > STALE_AFTER_MS) await startRun('boot');
    } catch (err) {
      console.error('[newsJob] boot run failed:', err.message);
    }
  }, BOOT_DELAY_MS);
}

module.exports = scheduleNews;
