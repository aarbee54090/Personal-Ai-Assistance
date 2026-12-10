// Everything that changes a task -- creating and editing it, its timer,
// completing, reopening, postponing, skipping, deleting -- in one place,
// shared by the REST endpoints and chat so both behave the same.
//
// The timer: one task at a time. Starting a task pauses whichever other one
// is running. It pauses and resumes rather than stops: a paused task keeps
// its session clock, and Start carries on from there. Completing, postponing
// or skipping ends the session. Every time the timer stops -- a pause, a
// completion, a postpone -- writes a TimeLog (the record) and adds its
// seconds to the task's total.

const Task = require('../../models/Task');
const TimeLog = require('../../models/TimeLog');
const taskLinks = require('../gts/taskLinks');
const { httpError, isDateString } = require('../gts/sanitize');
const schedule = require('./schedule');
const env = require('../../config/env');
const { todayDateString, shiftDateString, localDateString, startOfLocalDay } = require('../../utils/today');

const { TASK_KINDS, REPEATS_BY_KIND, WEEKDAYS, MAX_DONE_DATES } = Task;
const MAX_DAYS_AHEAD = 366;
const MAX_TITLE = 200;
const MAX_NOTES = 2000;

// '2026-02-30' matches the pattern but isn't a day.
function isRealDate(value) {
  return isDateString(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function cleanDays(value) {
  const days = (Array.isArray(value) ? value : [])
    .map((d) => String(d).trim().toLowerCase())
    .filter((d) => WEEKDAYS.includes(d));
  return [...new Set(days)].sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b));
}

// Validated fields for a new task (`existing` null) or an edit. Changing a
// task's kind or repeat starts its schedule over from today, so misses under
// the old schedule don't carry into the new one.
function taskFields(body, existing = null, now = new Date()) {
  const today = todayDateString(now);
  const fields = {};

  if (body.title !== undefined || !existing) {
    const title = String(body.title == null ? '' : body.title).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
    if (!title) throw httpError(400, 'Give the task a title.');
    fields.title = title;
  }
  if (body.notes !== undefined) fields.notes = String(body.notes == null ? '' : body.notes).trim().slice(0, MAX_NOTES);
  if (body.durationMinutes !== undefined || !existing) {
    const duration = Number(body.durationMinutes ?? 0);
    if (!Number.isInteger(duration) || duration < 0 || duration > 1440) throw httpError(400, 'Timer duration must be between 0 and 1440 minutes.');
    fields.durationMinutes = duration;
  }

  const kind = body.kind !== undefined ? body.kind : existing ? existing.kind : 'daily';
  if (!TASK_KINDS.includes(kind)) throw httpError(400, 'A task is either daily or weekly.');
  const repeat = body.repeat !== undefined ? body.repeat : existing && existing.kind === kind ? existing.repeat : 'once';
  if (!REPEATS_BY_KIND[kind].includes(repeat)) {
    throw httpError(
      400,
      kind === 'daily'
        ? 'A daily task repeats every day, on chosen weekdays, or is for one date.'
        : 'A weekly task is done once, or repeats every week.'
    );
  }

  let days = [];
  if (repeat === 'weekdays') {
    days = cleanDays(body.days !== undefined ? body.days : existing ? existing.days : []);
    if (!days.length) throw httpError(400, 'Pick at least one weekday.');
  }

  const scheduleChanged = !existing || existing.kind !== kind || existing.repeat !== repeat;
  let date = existing && !scheduleChanged && existing.date ? existing.date : today;
  if (body.date !== undefined && body.date !== null && body.date !== '') {
    if (!isRealDate(body.date)) throw httpError(400, 'The date must be a real day (YYYY-MM-DD).');
    const unchanged = existing && !scheduleChanged && body.date === existing.date;
    if (body.date < today && !unchanged) throw httpError(400, 'That day has already passed — pick today or a later day.');
    if (body.date > shiftDateString(today, MAX_DAYS_AHEAD)) throw httpError(400, 'Pick a day within the next year.');
    date = body.date;
  }

  Object.assign(fields, { kind, repeat, days, date });
  // A repeating task never finishes -- its progress is doneDates.
  if (repeat !== 'once') fields.status = 'pending';
  return fields;
}

async function createTask(body, now = new Date()) {
  const fields = taskFields(body, null, now);
  return Task.create({ ...fields, queuedAt: now });
}

async function updateTask(task, body, now = new Date()) {
  task.set(taskFields(body, task, now));
  await task.save();
  return task;
}

// ---------- timer ----------
// Requests can overlap -- a double-click, two Start taps in a row, chat and
// the page at once, a second device. So every change to a timer is claimed
// with one conditional update: a session is logged once, and only one timer
// is left running.

async function writeLog(task, { startedAt, endedAt, outcome }) {
  return TimeLog.create({
    taskId: task._id,
    title: task.title,
    kind: task.kind,
    date: localDateString(startedAt),
    startedAt,
    endedAt,
    seconds: Math.max(0, Math.floor((endedAt - startedAt) / 1000)),
    outcome,
  });
}

const TIMER_FIELDS = 'timerStartedAt totalSeconds timerPausedAt sessionSeconds';

// Stops a running timer: logs the stretch and adds it to the task's total,
// both already stored when this returns. 'paused' keeps the session going
// (its clock is kept for Resume); any other outcome ends it. Returns the
// log, or null when nothing was running -- including when another request
// stopped this stretch first (the task is then brought up to date instead).
async function stopTimerOn(task, outcome, now) {
  if (!task.timerStartedAt) return null;
  const startedAt = new Date(task.timerStartedAt);
  const endedAt = now < startedAt ? startedAt : now; // never a negative session
  const seconds = Math.floor((endedAt - startedAt) / 1000);
  const update =
    outcome === 'paused'
      ? { $set: { timerStartedAt: null, timerPausedAt: endedAt }, $inc: { totalSeconds: seconds, sessionSeconds: seconds } }
      : { $set: { timerStartedAt: null, timerPausedAt: null, sessionSeconds: 0 }, $inc: { totalSeconds: seconds } };
  const claimed = await Task.findOneAndUpdate({ _id: task._id, timerStartedAt: startedAt }, update, {
    new: true,
    projection: TIMER_FIELDS,
  });
  const current = claimed || (await Task.findById(task._id, TIMER_FIELDS));
  if (current) {
    for (const field of TIMER_FIELDS.split(' ')) task[field] = current[field];
  }
  return claimed ? writeLog(task, { startedAt, endedAt, outcome }) : null;
}

// Ends a paused session (completing, postponing or skipping a paused task):
// the next Start begins from zero. Saved with the caller's own save().
function endSession(task) {
  task.timerPausedAt = null;
  task.sessionSeconds = 0;
}

// Of two timers started at once, the later start is the one that keeps going.
function startedLater(a, b) {
  const diff = new Date(a.timerStartedAt) - new Date(b.timerStartedAt);
  return diff ? diff > 0 : String(a._id) > String(b._id);
}

// Starts the timer, or resumes it when the task was paused today. `stopped`
// lists another task that was running -- it's paused, not ended.
async function startTimer(task, now = new Date()) {
  if (task.status !== 'pending') throw httpError(400, 'This task is finished — reopen it to work on it again.');
  if (task.timerStartedAt) return { task, stopped: [], resumed: false };
  const resumed = schedule.isPaused(task, now);
  // Working on it now also brings a postponed task back.
  const started = await Task.findOneAndUpdate(
    { _id: task._id, status: 'pending', timerStartedAt: null },
    { $set: { timerStartedAt: now, postponedUntil: null, timerPausedAt: null, ...(resumed ? {} : { sessionSeconds: 0 }) } },
    { new: true }
  );
  if (!started) {
    // Another request got there first: it's running already, or finished.
    const current = await Task.findById(task._id);
    if (!current) throw httpError(404, 'Task not found');
    if (current.status !== 'pending') throw httpError(400, 'This task is finished — reopen it to work on it again.');
    return { task: current, stopped: [], resumed: false };
  }

  // One timer at a time. Each start keeps only the newest running timer it
  // can see, so when starts overlap, whichever looks last leaves exactly one.
  const running = await Task.find({ timerStartedAt: { $ne: null } });
  const newest = running.reduce((best, t) => (startedLater(t, best) ? t : best), started);
  const stopped = [];
  for (const other of running) {
    if (other._id.equals(newest._id)) continue;
    if ((await stopTimerOn(other, 'paused', now)) && !other._id.equals(task._id)) stopped.push(other);
  }
  return { task: (await Task.findById(task._id)) || started, stopped, resumed };
}

// Pauses at this exact moment: the stretch so far is recorded, and the
// session clock stays where it is until Start resumes it.
async function pauseTimer(task, now = new Date()) {
  const log = await stopTimerOn(task, 'paused', now);
  return { task, log };
}

// ---------- finishing ----------

async function completeTask(task, now = new Date()) {
  const today = todayDateString(now);
  const repeating = schedule.isRepeating(task);
  if (task.status !== 'pending') {
    if (task.status === 'done') return { task, log: null };
    throw httpError(400, 'This task was skipped — reopen it first.');
  }
  const doneAlready = repeating && task.doneDates.includes(today);
  if (doneAlready && !task.timerStartedAt) return { task, log: null };

  // Claimed in one conditional update, so of two completes at once only one
  // records the completion; the other just reports the finished task.
  if (!doneAlready) {
    const { modifiedCount } = await Task.updateOne(
      repeating ? { _id: task._id, status: 'pending', doneDates: { $ne: today } } : { _id: task._id, status: 'pending' },
      repeating ? { $addToSet: { doneDates: today } } : { $set: { status: 'done', completedAt: now } }
    );
    if (!modifiedCount) return { task: (await Task.findById(task._id)) || task, log: null };
  }

  // With no timer running, the completion is still recorded, at 0 seconds.
  const log =
    (await stopTimerOn(task, 'completed', now)) ||
    (doneAlready ? null : await writeLog(task, { startedAt: now, endedAt: now, outcome: 'completed' }));
  if (repeating) {
    task.doneDates = [...new Set([...task.doneDates, today])].sort().slice(-MAX_DONE_DATES);
  } else {
    task.status = 'done';
  }
  endSession(task);
  task.completedAt = now;
  task.postponedUntil = null;
  task.skipReason = null;
  await task.save();
  await taskLinks.onTaskStatusChanged(task); // a finished follow-up marks its lead contacted
  return { task, log };
}

// Undoes today's completion (a repeating task) or reopens a finished or
// skipped one-off. The completion's record goes with it; time actually
// worked stays, as a plain stop.
async function reopenTask(task, now = new Date()) {
  const today = todayDateString(now);
  if (schedule.isRepeating(task)) {
    if (!task.doneDates.includes(today)) throw httpError(400, "It isn't marked done today.");
    task.doneDates = task.doneDates.filter((d) => d !== today);
  } else {
    if (task.status === 'pending') return { task };
    task.status = 'pending';
    task.skipReason = null;
  }
  task.completedAt = null;
  await task.save();

  const log = await TimeLog.findOne({ taskId: task._id, outcome: 'completed' }).sort({ endedAt: -1 });
  if (log && log.seconds > 0) {
    log.outcome = 'stopped';
    await log.save();
  } else if (log) {
    await log.deleteOne();
  }
  await taskLinks.onTaskStatusChanged(task);
  return { task };
}

// until: 'later' (back of today's line), 'tomorrow', or a later 'YYYY-MM-DD'.
// A one-day task simply moves to that day. Anything that repeats keeps its
// days: it's hidden until then, and today still counts as missed -- the
// daily rule is that a day's task gets done that day.
async function postponeTask(task, until = 'later', now = new Date()) {
  if (task.status !== 'pending') throw httpError(400, 'Only an open task can be postponed.');
  const today = todayDateString(now);
  let day = null;
  if (until === 'tomorrow') day = shiftDateString(today, 1);
  else if (until !== 'later') {
    if (!isRealDate(until) || until <= today) throw httpError(400, 'Postpone to later today, tomorrow, or a later day.');
    if (until > shiftDateString(today, MAX_DAYS_AHEAD)) throw httpError(400, 'You can postpone up to a year ahead.');
    day = until;
  }

  const log = await stopTimerOn(task, 'postponed', now);
  endSession(task);
  task.queuedAt = now;
  if (!day) {
    task.postponedUntil = null;
  } else if (task.kind === 'daily' && !schedule.isRepeating(task)) {
    task.date = day;
    task.postponedUntil = null;
  } else {
    task.postponedUntil = startOfLocalDay(day);
  }
  await task.save();
  await taskLinks.onTaskStatusChanged(task); // a moved follow-up moves its lead's date
  return { task, log, day };
}

// Chat's "I skipped X": a one-off closes; anything that repeats is off
// until tomorrow, where it shows as missed.
async function skipTask(task, now = new Date()) {
  if (schedule.isRepeating(task)) return postponeTask(task, 'tomorrow', now);
  const log = await stopTimerOn(task, 'stopped', now);
  endSession(task);
  task.status = 'skipped';
  task.postponedUntil = null;
  await task.save();
  await taskLinks.onTaskStatusChanged(task);
  return { task, log, day: null };
}

// A running timer is logged first, so the time worked stays in the record.
async function deleteTask(task, now = new Date()) {
  await stopTimerOn(task, 'stopped', now);
  await task.deleteOne();
  await taskLinks.onTasksRemoved([task]);
}

// ---------- reading ----------

async function openTasks() {
  return Task.find({ status: 'pending' });
}

// Today's line plus the numbers the Today page shows.
async function todaySummary(now = new Date()) {
  const today = todayDateString(now);
  const weekStart = schedule.weekStartOf(today);
  const [open, finishedThisWeek, logsToday] = await Promise.all([
    openTasks(),
    Task.find({ status: 'done', completedAt: { $gte: startOfLocalDay(weekStart) } }),
    TimeLog.find({ date: today }, 'taskId seconds'),
  ]);

  const secondsToday = new Map();
  for (const log of logsToday) {
    const key = String(log.taskId);
    secondsToday.set(key, (secondsToday.get(key) || 0) + log.seconds);
  }
  // `todaySeconds`: finished sessions today, not counting a running one.
  const describe = (t) => ({ ...schedule.describeTask(t, now), todaySeconds: secondsToday.get(String(t._id)) || 0 });

  const queue = schedule.todayQueue(open, now);
  const running = open.find((t) => t.timerStartedAt) || null;
  // The latest pause today: what the top bar shows when nothing is running.
  const paused =
    open
      .filter((t) => schedule.isPaused(t, now))
      .sort((a, b) => new Date(b.timerPausedAt) - new Date(a.timerPausedAt))[0] || null;
  const due = open.filter((t) => schedule.isDueOn(t, today));
  const dailyDue = due.filter((t) => t.kind === 'daily');
  const weeklyDue = due.filter((t) => t.kind === 'weekly');
  const dailyDoneToday =
    open.filter((t) => t.kind === 'daily' && schedule.isRepeating(t) && schedule.doneOn(t, today)).length +
    finishedThisWeek.filter((t) => t.kind === 'daily' && schedule.doneOn(t, today)).length;
  const weeklyDoneThisWeek =
    open.filter((t) => schedule.doneThisWeek(t, today)).length + finishedThisWeek.filter((t) => schedule.doneThisWeek(t, today)).length;
  const missed = dailyDue.filter((t) => schedule.missedDays(t, today) > 0);
  const postponed = due.filter((t) => schedule.isPostponed(t, now) && !t.timerStartedAt);
  // Finished today, newest first: repeating tasks done today, and one-offs
  // completed today.
  const done = [
    ...open.filter((t) => schedule.isRepeating(t) && schedule.doneOn(t, today)),
    ...finishedThisWeek.filter((t) => schedule.doneOn(t, today)),
  ].sort((a, b) => new Date(b.completedAt || 0) - new Date(a.completedAt || 0));

  return {
    date: today,
    timezone: env.timezone,
    serverTime: now,
    queue: queue.map(describe),
    running: running ? describe(running) : null,
    paused: paused ? describe(paused) : null,
    postponed: postponed.map(describe),
    done: done.map(describe),
    stats: {
      dailyLeft: dailyDue.length,
      dailyDone: dailyDoneToday,
      dailyTotal: dailyDue.length + dailyDoneToday,
      weeklyLeft: weeklyDue.length,
      weeklyDoneThisWeek,
      missedTasks: missed.length,
      missedDays: missed.reduce((sum, t) => sum + schedule.missedDays(t, today), 0),
      postponed: postponed.length,
      trackedSecondsToday: logsToday.reduce((sum, l) => sum + l.seconds, 0) + (running ? schedule.runningSeconds(running, now) : 0),
    },
  };
}

// The daily tasks on each of `count` days from today. Today also lists the
// missed ones it's carrying.
async function agenda(count = 7, now = new Date()) {
  const today = todayDateString(now);
  const n = Math.min(Math.max(Number(count) || 7, 1), 31);
  const tasks = await Task.find({ kind: 'daily', status: { $in: ['pending', 'done'] } });
  const days = [];
  for (let i = 0; i < n; i += 1) {
    const day = shiftDateString(today, i);
    const items = tasks
      .filter((t) => schedule.isScheduledOn(t, day) || (i === 0 && schedule.isDueOn(t, today)))
      .map((t) => ({
        _id: t._id,
        title: t.title,
        repeat: t.repeat,
        days: t.days,
        done: schedule.doneOn(t, day) || (!schedule.isRepeating(t) && t.status === 'done'),
        missedDays: i === 0 ? schedule.missedDays(t, today) : 0,
      }))
      .sort((a, b) => b.missedDays - a.missedDays || a.title.localeCompare(b.title));
    days.push({ date: day, tasks: items });
  }
  return days;
}

module.exports = {
  taskFields,
  createTask,
  updateTask,
  startTimer,
  pauseTimer,
  completeTask,
  reopenTask,
  postponeTask,
  skipTask,
  deleteTask,
  todaySummary,
  agenda,
  isRealDate,
  MAX_DAYS_AHEAD,
};
