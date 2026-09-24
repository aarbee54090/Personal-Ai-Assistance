const env = require('../config/env');

// Single definition of "today" for anything keyed by date (Capacity,
// Schedule, recurring instances). Must be the user's local date, not UTC --
// otherwise for ~5h45m every night in Nepal (00:00-05:45 local) capacity is
// saved under one date and the planner looks it up under another.
function todayDateString() {
  return new Date().toLocaleDateString('en-CA', { timeZone: env.timezone });
}

// Calendar-day arithmetic on YYYY-MM-DD strings ("yesterday" = -1). Done in
// UTC on purpose: the input is already a local date, so no timezone applies.
function shiftDateString(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

module.exports = { todayDateString, shiftDateString };
