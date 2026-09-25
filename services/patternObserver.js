// Detects the three behavioral patterns from the design doc:
//  - interruption pattern consistently outweighing planned work (Section 5)
//  - repeated reschedules relative to the goal's own priority (Section 7)
//  - contradiction between stated goal weight and actual behavior (Section 8)
//  - stale goals untouched for 3+ weeks (Section 3 / 12)
//
// This module only ever writes Pattern records and reads state -- it never
// changes a Goal's weight or a Task's status itself. Surfacing happens via
// the weekly review (batched) or, for genuinely urgent cases, immediately.

const Pattern = require('../models/Pattern');
const Goal = require('../models/Goal');

const RESCHEDULE_THRESHOLD = { High: 2, Medium: 3, Low: 4 };
const STALE_GOAL_DAYS = 21;

async function checkRescheduleThreshold(task, goal) {
  const threshold = goal ? RESCHEDULE_THRESHOLD[goal.weight] : RESCHEDULE_THRESHOLD.Low;
  if (task.rescheduleCount >= threshold) {
    await Pattern.findOneAndUpdate(
      { type: 'reschedule', taskId: task._id, surfaced: false },
      { $set: { occurrences: task.rescheduleCount } },
      { upsert: true, new: true }
    );
    return true;
  }
  return false;
}

async function checkStaleGoals() {
  const cutoff = new Date(Date.now() - STALE_GOAL_DAYS * 24 * 60 * 60 * 1000);
  const staleGoals = await Goal.find({ status: 'active', lastTouchedAt: { $lt: cutoff } });

  for (const goal of staleGoals) {
    await Pattern.findOneAndUpdate(
      { type: 'stale_goal', goalId: goal._id, surfaced: false },
      { $set: { windowStart: goal.lastTouchedAt } },
      { upsert: true, new: true }
    );
  }
  return staleGoals;
}

// Called after logging an interruption message; increments a rolling
// occurrence count rather than firing on every single interruption.
async function recordInterruption(goalOrDomain) {
  const pattern = await Pattern.findOneAndUpdate(
    { type: 'interruption', goalId: goalOrDomain, surfaced: false },
    { $inc: { occurrences: 1 } },
    { upsert: true, new: true }
  );
  return pattern;
}

// Called after a task is marked done. A completed task's outstanding
// reschedule pattern is no longer a live concern -- resolve it rather than
// letting it surface after the fact as if the task were still stalling.
async function recordCompletion(task) {
  await Pattern.updateMany(
    { type: 'reschedule', taskId: task._id, surfaced: false },
    { $set: { surfaced: true, resolvedAction: 'completed' } }
  );
}

// Read-only lookups for the planner (dailyPlanner.js) to turn an observed
// pattern into an actual scheduling decision, e.g. "you keep rescheduling
// this" -> "so schedule it earlier today". Deliberately just returns ids;
// the planner decides what to do with them, this module still never
// mutates a Task/Goal itself.
async function getEscalatedTaskIds() {
  const patterns = await Pattern.find({ type: 'reschedule', surfaced: false, taskId: { $ne: null } });
  return new Set(patterns.map((p) => String(p.taskId)));
}

async function getEscalatedGoalIds() {
  const patterns = await Pattern.find({ type: 'stale_goal', surfaced: false, goalId: { $ne: null } });
  return new Set(patterns.map((p) => String(p.goalId)));
}

module.exports = {
  STALE_GOAL_DAYS,
  checkRescheduleThreshold,
  checkStaleGoals,
  recordInterruption,
  recordCompletion,
  getEscalatedTaskIds,
  getEscalatedGoalIds,
};
