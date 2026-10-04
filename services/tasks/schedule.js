// Which tasks belong on which day, and how far behind a daily task is.
// Plain functions of a task and a date -- no database -- so the REST API,
// chat, the reminder job and the reviews all agree. The rules are described
// on the model (models/Task.js).

const { WEEKDAYS } = require('../../models/Task');
const { todayDateString, shiftDateString, localDateString } = require('../../utils/today');

const DAY_MS = 24 * 60 * 60 * 1000;
// A task untouched for longer than this reports at most this many missed
// days, so one ancient task can't make every request walk years of dates.
const MAX_SCAN_DAYS = 366;

function weekdayOf(dateStr) {
  return WEEKDAYS[new Date(`${dateStr}T00:00:00Z`).getUTCDay()];
}

// Weeks start on Monday.
function weekStartOf(dateStr) {
  const dow = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  return shiftDateString(dateStr, -((dow + 6) % 7));
}

function daysBetween(fromDateStr, toDateStr) {
  return Math.round((Date.parse(`${toDateStr}T00:00:00Z`) - Date.parse(`${fromDateStr}T00:00:00Z`)) / DAY_MS);
}

function isRepeating(task) {
  return task.repeat !== 'once';
}

// Every task gets a date when it's created; this only covers a record that
// somehow has none.
function startDate(task) {
  return task.date || localDateString(task.createdAt || new Date());
}

function lastDoneDate(task) {
  const dates = task.doneDates || [];
  return dates.length ? dates[dates.length - 1] : null;
}

// Is `day` one of this daily task's days? Weekly tasks have no days.
function isScheduledOn(task, day) {
  if (task.kind !== 'daily') return false;
  if (task.repeat === 'once') return day === startDate(task);
  if (day < startDate(task)) return false;
  if (task.repeat === 'everyday') return true;
  if (task.repeat === 'weekdays') return (task.days || []).includes(weekdayOf(day));
  return false;
}

// How many of its days a daily task has fallen behind, not counting today.
// One-day task: days since its day. Repeating task: its days since the last
// time it was finished (or since it started). Finishing it clears the count.
function missedDays(task, today) {
  if (task.kind !== 'daily' || task.status !== 'pending') return 0;
  if (!isRepeating(task)) {
    const day = startDate(task);
    return day < today ? Math.min(daysBetween(day, today), MAX_SCAN_DAYS) : 0;
  }
  let from = startDate(task);
  const last = lastDoneDate(task);
  if (last && last >= from) from = shiftDateString(last, 1);
  const earliest = shiftDateString(today, -MAX_SCAN_DAYS);
  if (from < earliest) from = earliest;
  let count = 0;
  for (let d = from; d < today; d = shiftDateString(d, 1)) {
    if (isScheduledOn(task, d)) count += 1;
  }
  return count;
}

function doneOn(task, day) {
  if (isRepeating(task)) return (task.doneDates || []).includes(day);
  return task.status === 'done' && !!task.completedAt && localDateString(task.completedAt) === day;
}

function doneThisWeek(task, today) {
  if (task.kind !== 'weekly') return false;
  const weekStart = weekStartOf(today);
  if (isRepeating(task)) {
    const last = lastDoneDate(task);
    return !!last && last >= weekStart;
  }
  return task.status === 'done' && !!task.completedAt && localDateString(task.completedAt) >= weekStart;
}

// Belongs in `today`'s line -- whether or not it's been postponed for now.
function isDueOn(task, today) {
  if (task.status !== 'pending') return false;
  if (task.kind === 'daily') {
    if (!isRepeating(task)) return startDate(task) <= today;
    if (doneOn(task, today)) return false;
    return isScheduledOn(task, today) || missedDays(task, today) > 0;
  }
  if (startDate(task) > today) return false;
  return isRepeating(task) ? !doneThisWeek(task, today) : true;
}

function isPostponed(task, now) {
  return !!task.postponedUntil && new Date(task.postponedUntil) > now;
}

// Paused today, so Start resumes its session where it left off. A pause
// from an earlier day has lapsed: that task starts fresh.
function isPaused(task, now = new Date()) {
  return (
    !task.timerStartedAt &&
    task.status === 'pending' &&
    !!task.timerPausedAt &&
    localDateString(task.timerPausedAt) === todayDateString(now)
  );
}

// The running task first, then paused ones (latest pause first) so Resume
// stays at hand, then daily tasks (they can't wait), then weekly ones (free
// time); within each, in line order.
function compareQueue(a, b, now = new Date()) {
  const rank = (t) => (t.timerStartedAt ? 0 : isPaused(t, now) ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (rank(a) === 1) return new Date(b.timerPausedAt) - new Date(a.timerPausedAt);
  if (a.kind !== b.kind) return a.kind === 'daily' ? -1 : 1;
  return new Date(a.queuedAt || a.createdAt) - new Date(b.queuedAt || b.createdAt);
}

// What the Today page works through, one task at a time.
function todayQueue(tasks, now = new Date()) {
  const today = todayDateString(now);
  return tasks
    .filter((t) => t.timerStartedAt || isPaused(t, now) || (isDueOn(t, today) && !isPostponed(t, now)))
    .sort((a, b) => compareQueue(a, b, now));
}

function runningSeconds(task, now = new Date()) {
  return task.timerStartedAt ? Math.max(0, Math.floor((now - new Date(task.timerStartedAt)) / 1000)) : 0;
}

// The session clock before its running stretch: what a paused task shows,
// and what a running one counts up from.
function sessionSecondsOf(task, now = new Date()) {
  return task.timerStartedAt || isPaused(task, now) ? task.sessionSeconds || 0 : 0;
}

// A task as the API returns it: the stored fields plus where it stands today.
function describeTask(task, now = new Date()) {
  const today = todayDateString(now);
  const plain = typeof task.toObject === 'function' ? task.toObject() : { ...task };
  return {
    ...plain,
    lastDoneDate: lastDoneDate(task),
    missedDays: missedDays(task, today),
    doneToday: doneOn(task, today),
    doneThisWeek: doneThisWeek(task, today),
    dueToday: isDueOn(task, today),
    postponed: isPostponed(task, now),
    paused: isPaused(task, now),
    runningSeconds: runningSeconds(task, now),
    sessionSeconds: sessionSecondsOf(task, now),
  };
}

module.exports = {
  weekdayOf,
  weekStartOf,
  daysBetween,
  isRepeating,
  startDate,
  lastDoneDate,
  isScheduledOn,
  missedDays,
  doneOn,
  doneThisWeek,
  isDueOn,
  isPostponed,
  isPaused,
  compareQueue,
  todayQueue,
  runningSeconds,
  sessionSecondsOf,
  describeTask,
  MAX_SCAN_DAYS,
};
