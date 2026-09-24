module.exports = {
  port: process.env.PORT || 3000,
  mongoUri: process.env.MONGO_URI,
  aiApiKey: process.env.AI_API_KEY,
  timezone: process.env.DEFAULT_TIMEZONE || 'Asia/Kathmandu',
  weeklyReviewIntervalDays: Number(process.env.WEEKLY_REVIEW_INTERVAL_DAYS || 7),
  maxNudgesPerTaskPerDay: Number(process.env.MAX_NUDGES_PER_TASK_PER_DAY || 2),
  // No "available windows" concept exists yet -- Capacity only stores a
  // duration ("I have 3 hours today"), not a start time. V1 of the planner
  // treats today as one window starting at this hour, sized to that duration.
  workdayStartHour: Number(process.env.WORKDAY_START_HOUR || 9),
};
