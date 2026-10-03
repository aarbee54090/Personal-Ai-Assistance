const isProduction = process.env.NODE_ENV === 'production';

// "https://a.com, https://b.com/" -> ['https://a.com', 'https://b.com']
function originList(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const LOCAL_FRONTEND_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

// A whole number >= 0 from the environment; unset, blank or garbage -> fallback
// (a blank variable in a hosting dashboard must not silently become 0).
function wholeNumber(value, fallback) {
  const n = Number(value);
  return value !== undefined && String(value).trim() !== '' && Number.isInteger(n) && n >= 0 ? n : fallback;
}

module.exports = {
  port: process.env.PORT || 3000,
  mongoUri: process.env.MONGO_URI,
  aiApiKey: process.env.AI_API_KEY,
  timezone: process.env.DEFAULT_TIMEZONE || 'Asia/Kathmandu',
  weeklyReviewIntervalDays: Number(process.env.WEEKLY_REVIEW_INTERVAL_DAYS || 7),
  maxNudgesPerTaskPerDay: Number(process.env.MAX_NUDGES_PER_TASK_PER_DAY || 2),

  // ---------- auth (see docs/phase-1a-auth.md) ----------
  isProduction,
  // Browser origins allowed to call the API. Local development defaults to the
  // frontend's dev server; production must list the deployed frontend.
  corsOrigins: originList(process.env.CORS_ORIGINS).length
    ? originList(process.env.CORS_ORIGINS)
    : isProduction
      ? []
      : LOCAL_FRONTEND_ORIGINS,
  sessionDays: wholeNumber(process.env.SESSION_DAYS, 30) || 30,
  // Secure cookies need HTTPS; http://localhost can't set them in every browser.
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProduction,
  // Proxies in front of the app (Render has one), so req.ip is the client's.
  trustProxy: wholeNumber(process.env.TRUST_PROXY, isProduction ? 1 : 0),
};

// Settings that would leave production insecure or broken. server.js refuses
// to start with any of these.
module.exports.productionConfigProblems = function productionConfigProblems() {
  const env = module.exports;
  if (!env.isProduction) return [];
  const problems = [];
  if (!env.corsOrigins.length) problems.push('CORS_ORIGINS must list the frontend origin (e.g. https://your-app.vercel.app).');
  const insecure = env.corsOrigins.filter((o) => !o.startsWith('https://'));
  if (insecure.length) problems.push(`CORS_ORIGINS must be https in production: ${insecure.join(', ')}`);
  if (!env.cookieSecure) problems.push('COOKIE_SECURE must not be false in production.');
  return problems;
};
