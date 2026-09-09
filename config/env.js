module.exports = {
  port: process.env.PORT || 3000,
  mongoUri: process.env.MONGO_URI,
  aiApiKey: process.env.AI_API_KEY,
  timezone: process.env.DEFAULT_TIMEZONE || 'Asia/Kathmandu',
  weeklyReviewIntervalDays: Number(process.env.WEEKLY_REVIEW_INTERVAL_DAYS || 7),
  maxNudgesPerTaskPerDay: Number(process.env.MAX_NUDGES_PER_TASK_PER_DAY || 2),
};
