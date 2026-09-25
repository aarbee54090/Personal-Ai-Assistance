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

// The user's local calendar date of any instant, 'YYYY-MM-DD'.
function localDateString(date) {
  return new Date(date).toLocaleDateString('en-CA', { timeZone: env.timezone });
}

// A due *date* stored as a Date: UTC midnight of that calendar day -- the
// same value the task modal's date picker sends (new Date('YYYY-MM-DD')),
// so deadlines set by code and by hand compare and display alike.
function dueDateFor(dateStr) {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

// Inverse of dueDateFor: the calendar day a due date stands for.
function dueDateString(date) {
  return new Date(date).toISOString().slice(0, 10);
}

module.exports = { todayDateString, shiftDateString, localDateString, dueDateFor, dueDateString };
