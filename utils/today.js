const env = require('../config/env');

// Single definition of "today" for anything keyed by date (Capacity,
// Schedule, recurring instances). Must be the user's local date, not UTC --
// otherwise for ~5h45m every night in Nepal (00:00-05:45 local) capacity is
// saved under one date and the planner looks it up under another.
// `now` is injectable so date logic can be tested at any instant.
function todayDateString(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: env.timezone });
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

// ---------- wall-clock time in a timezone, independent of the server's ----------
// Everything below works from env.timezone (or an explicit tz) through Intl,
// so the result is the same whether the server runs in UTC (Render) or in
// Nepal (a local PC). See docs/timezone-locations.md for the older code that
// still depends on the server's timezone.

const partsFormatters = new Map();
function partsFormatter(tz) {
  if (!partsFormatters.has(tz)) {
    partsFormatters.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    );
  }
  return partsFormatters.get(tz);
}

// { date: 'YYYY-MM-DD', time: 'HH:mm:ss' } as a wall clock in `tz` shows it.
function localParts(date, tz = env.timezone) {
  const parts = Object.fromEntries(partsFormatter(tz).formatToParts(new Date(date)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

// How far `tz`'s wall clock is ahead of UTC at `instant`, in ms.
function offsetMs(instant, tz) {
  const { date, time } = localParts(instant, tz);
  const wallAsUtc = Date.parse(`${date}T${time}Z`);
  return wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

// The instant at which `tz`'s wall clock reads dateStr + timeStr. Checked a
// second time so a DST change between the guess and the answer is handled.
function zonedTimeToInstant(dateStr, timeStr = '00:00:00', tz = env.timezone) {
  const wallAsUtc = Date.parse(`${dateStr}T${timeStr.length === 5 ? `${timeStr}:00` : timeStr}Z`);
  let guess = wallAsUtc - offsetMs(new Date(wallAsUtc), tz);
  const offsetAtGuess = offsetMs(new Date(guess), tz);
  if (wallAsUtc - offsetAtGuess !== guess) guess = wallAsUtc - offsetAtGuess;
  return new Date(guess);
}

// Local midnight at the start of dateStr, as an instant.
function startOfLocalDay(dateStr, tz = env.timezone) {
  return zonedTimeToInstant(dateStr, '00:00:00', tz);
}

// The same wall-clock time `days` calendar days later (a meeting at 15:00
// stays at 15:00, even across a DST change where a day isn't 24h).
function shiftLocalDays(date, days, tz = env.timezone) {
  const { date: dateStr, time } = localParts(date, tz);
  const shifted = zonedTimeToInstant(shiftDateString(dateStr, days), time, tz);
  return new Date(shifted.getTime() + (new Date(date).getTime() % 1000));
}

module.exports = {
  todayDateString,
  shiftDateString,
  localDateString,
  dueDateFor,
  dueDateString,
  localParts,
  zonedTimeToInstant,
  startOfLocalDay,
  shiftLocalDays,
};
