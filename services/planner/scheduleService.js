// Stable boundary between callers (messageController, taskController,
// scheduleController) and the actual planning logic. Phase 1 had this as a
// stub; Phase 2 fills it in with dailyPlanner + schedulingEngine without any
// call site needing to change.

const Schedule = require('../../models/Schedule');
const Task = require('../../models/Task');
const { planToday } = require('./dailyPlanner');

async function recalculateForToday() {
  const { dateStr, windows, blocks, unscheduled } = await planToday();

  const unscheduledForStorage = unscheduled.map((u) => ({ taskId: u.task._id, reason: u.reason }));

  return Schedule.findOneAndUpdate(
    { date: dateStr },
    { $set: { availableWindows: windows, blocks, unscheduled: unscheduledForStorage, generatedAt: new Date() } },
    { upsert: true, new: true }
  );
}

// Schedule.blocks/unscheduled only store taskId -- shared by scheduleController
// (REST) and messageController (chat "plan my day") so both surfaces show the
// same task details (title + the tags the UI displays) without duplicating
// the lookup or a second round trip per block. The schedule itself spans
// every workspace; `workspace` is only here so the UI can label each block.
async function withTaskTitles(schedule) {
  const plain = schedule.toObject ? schedule.toObject() : schedule;
  const ids = [...plain.blocks.map((b) => b.taskId), ...(plain.unscheduled || []).map((u) => u.taskId)];
  const taskById = new Map(
    (await Task.find({ _id: { $in: ids } }, 'title impact energyRequired workspace')).map((t) => [String(t._id), t])
  );
  const enrich = (entry) => {
    const t = taskById.get(String(entry.taskId));
    return {
      ...entry,
      title: t ? t.title : null,
      impact: t ? t.impact : null,
      energyRequired: t ? t.energyRequired : null,
      workspace: t ? t.workspace : null,
    };
  };
  plain.blocks = plain.blocks.map(enrich);
  plain.unscheduled = (plain.unscheduled || []).map(enrich);
  return plain;
}

module.exports = { recalculateForToday, withTaskTitles };
