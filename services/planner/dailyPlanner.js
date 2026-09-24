// Orchestrates today's schedule: gather tasks/goals/capacity, rank with the
// existing priorityEngine, hand off to the deterministic schedulingEngine.
// This is application logic, not AI -- see schedulingEngine.js header.

const Task = require('../../models/Task');
const Goal = require('../../models/Goal');
const Capacity = require('../../models/Capacity');
const { rankTasks } = require('../priorityEngine');
const { getEscalatedTaskIds, getEscalatedGoalIds } = require('../patternObserver');
const { buildSchedule } = require('./schedulingEngine');
const env = require('../../config/env');

// A task/goal patternObserver has flagged (chronically rescheduled, or a
// goal gone stale) gets its score doubled before scheduling -- deterministic
// and fixed, not an LLM decision (see schedulingEngine.js header). This is
// the actual "pattern -> planning adjustment" link; patternObserver only
// ever wrote records before this, nothing read them back.
const ESCALATION_MULTIPLIER = 2;

function applyEscalation(ranked, escalatedTaskIds, escalatedGoalIds) {
  return ranked.map(({ task, score }) => {
    const taskEscalated = escalatedTaskIds.has(String(task._id));
    const goalEscalated = task.goalId && escalatedGoalIds.has(String(task.goalId));
    const escalated = taskEscalated || goalEscalated;
    return { task, score: escalated ? score * ESCALATION_MULTIPLIER : score, escalated };
  });
}

function todayDateString() {
  return new Date().toLocaleDateString('en-CA', { timeZone: env.timezone }); // 'YYYY-MM-DD'
}

// V1 has no multi-window/preferred-hours concept -- Capacity only stores a
// duration ("I have 3 hours today"), so today is treated as a single window
// starting at env.workdayStartHour. A day with no capacity entry, or 0
// hours (e.g. a day you've marked off), has no window at all.
function buildAvailableWindows(dateStr, capacityHours) {
  if (!capacityHours) return [];
  const start = new Date(`${dateStr}T00:00:00`);
  start.setHours(env.workdayStartHour, 0, 0, 0);
  const end = new Date(start.getTime() + capacityHours * 60 * 60 * 1000);
  return [{ start, end }];
}

function isToday(date, dateStr) {
  return new Date(date).toLocaleDateString('en-CA') === dateStr;
}

// Removes each interval's overlap from the window list, splitting a window
// in two when the interval falls in the middle of it.
function subtractIntervals(windows, intervals) {
  let remaining = windows.map((w) => ({ start: w.start, end: w.end }));

  for (const interval of intervals) {
    const next = [];
    for (const w of remaining) {
      if (interval.end <= w.start || interval.start >= w.end) {
        next.push(w); // no overlap
        continue;
      }
      if (interval.start > w.start) next.push({ start: w.start, end: interval.start });
      if (interval.end < w.end) next.push({ start: interval.end, end: w.end });
    }
    remaining = next;
  }

  return remaining;
}

async function planToday() {
  const dateStr = todayDateString();

  const [tasks, goals, capacity, escalatedTaskIds, escalatedGoalIds] = await Promise.all([
    Task.find({ status: 'pending' }),
    Goal.find({ status: 'active' }),
    Capacity.findOne({ date: dateStr }),
    getEscalatedTaskIds(),
    getEscalatedGoalIds(),
  ]);

  const goalsById = new Map(goals.map((g) => [String(g._id), g]));
  const capacityHours = capacity ? capacity.hours : null;
  const baseWindows = buildAvailableWindows(dateStr, capacityHours);

  // Fixed-time commitments (meetings, etc.) for today are placed
  // unconditionally and carved out of availability before anything else is
  // ranked -- they're ground truth, not something the engine gets to rank.
  const fixedTasks = tasks.filter((t) => t.fixedStart && t.fixedEnd && isToday(t.fixedStart, dateStr));
  const flexibleTasks = tasks.filter((t) => !(t.fixedStart && t.fixedEnd));

  const fixedBlocks = fixedTasks
    .map((t) => ({ taskId: t._id, start: t.fixedStart, end: t.fixedEnd, reason: 'fixed commitment' }))
    .sort((a, b) => a.start - b.start);

  const remainingWindows = subtractIntervals(baseWindows, fixedBlocks);

  // rankTasks' capacity filter drops anything too big for the whole day
  // BEFORE schedulingEngine ever sees it, so those tasks would otherwise
  // vanish silently instead of showing up as "didn't fit" -- diff the
  // input/output of rankTasks to catch them too.
  const ranked = rankTasks(flexibleTasks, goalsById, capacityHours);
  const escalated = applyEscalation(ranked, escalatedTaskIds, escalatedGoalIds);

  const { blocks: flexibleBlocks, unscheduled: placementUnscheduled } = buildSchedule(
    escalated,
    remainingWindows,
    { dateStr, goalsById }
  );

  const rankedIds = new Set(ranked.map((r) => String(r.task._id)));
  const tooLargeForToday = flexibleTasks
    .filter((t) => !rankedIds.has(String(t._id)))
    .map((task) => ({ task, reason: "estimated effort exceeds today's total capacity" }));

  const blocks = [...fixedBlocks, ...flexibleBlocks].sort((a, b) => a.start - b.start);
  const unscheduled = [...placementUnscheduled, ...tooLargeForToday];

  return { dateStr, windows: baseWindows, blocks, unscheduled };
}

module.exports = { planToday };
