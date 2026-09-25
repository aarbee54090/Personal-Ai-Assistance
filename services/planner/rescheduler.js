// Orchestrates inserting a new fixed-time commitment into today's schedule:
// create it as a fixed task (dailyPlanner carves it out of availability
// automatically), trigger a full recalculation, diff against the previous
// schedule, and check for a fixed-vs-fixed conflict to surface rather than
// resolve (two immovable commitments overlapping needs a human decision).
//
// Takes structured { title, start, end } -- it doesn't parse free text.
// Extracting that from a chat message ("customer meeting at 11:30") is
// timeExtractor.js's job, not this module's; keeping the boundary here means
// that extraction step could change without touching this file.

const Schedule = require('../../models/Schedule');
const Task = require('../../models/Task');
const scheduleService = require('./scheduleService');
const { diffSchedules } = require('./conflictResolver');
const env = require('../../config/env');
const { normalizeWorkspace } = require('../../utils/workspace');

function todayDateString() {
  return new Date().toLocaleDateString('en-CA', { timeZone: env.timezone });
}

function isToday(date, dateStr) {
  return new Date(date).toLocaleDateString('en-CA') === dateStr;
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

// The conflict check below stays across all workspaces on purpose: a GTS
// call and a personal appointment at the same hour still collide.
async function insertFixedCommitment({ title, start, end, workspace }) {
  if (!(end > start)) {
    throw new Error('end must be after start');
  }

  const dateStr = todayDateString();
  const previous = await Schedule.findOne({ date: dateStr });
  const previousBlocks = previous ? previous.blocks : [];

  const task = await Task.create({
    title,
    workspace: normalizeWorkspace(workspace),
    status: 'pending',
    fixedStart: start,
    fixedEnd: end,
    effortMinutes: Math.round((end - start) / 60000),
    estimateSource: 'user',
  });

  const otherFixed = await Task.find({
    status: 'pending',
    _id: { $ne: task._id },
    fixedStart: { $ne: null },
    fixedEnd: { $ne: null },
  });
  const conflicts = otherFixed
    .filter((t) => isToday(t.fixedStart, dateStr) && overlaps(start, end, t.fixedStart, t.fixedEnd))
    .map((t) => ({ taskId: t._id, title: t.title, start: t.fixedStart, end: t.fixedEnd }));

  const updated = await scheduleService.recalculateForToday();
  const rawDiff = diffSchedules(previousBlocks, updated.blocks);

  const touchedIds = [
    ...rawDiff.moved.map((m) => m.taskId),
    ...rawDiff.newlyScheduled.map((m) => m.taskId),
    ...rawDiff.droppedFromSchedule.map((m) => m.taskId),
  ];
  const titleById = new Map(
    (await Task.find({ _id: { $in: touchedIds } }, 'title')).map((t) => [String(t._id), t.title])
  );
  const withTitles = (entries) => entries.map((e) => ({ ...e, title: titleById.get(String(e.taskId)) || null }));
  const diff = {
    moved: withTitles(rawDiff.moved),
    unchanged: rawDiff.unchanged,
    droppedFromSchedule: withTitles(rawDiff.droppedFromSchedule),
    newlyScheduled: withTitles(rawDiff.newlyScheduled),
  };

  return { task, schedule: updated, diff, conflicts };
}

module.exports = { insertFixedCommitment };
