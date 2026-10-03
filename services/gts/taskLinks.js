// Connects leads and content items to ordinary Tasks, so business work
// shows up on Today like everything else. The task is the single source of
// truth for "what's next":
//   - a lead's nextFollowUpAt only mirrors its open follow-up task's day
//     (syncLeadFollowUp), it's never set independently;
//   - finishing a linked task updates its record (onTaskStatusChanged).
// A follow-up is a one-day daily task on its follow-up date; a content task
// is a one-day daily task the day before the piece goes out, or a weekly
// (free-time) task when the piece has no date yet.

const Task = require('../../models/Task');
const Lead = require('../../models/Lead');
const ContentItem = require('../../models/ContentItem');
const { todayDateString, shiftDateString, localDateString, dueDateFor } = require('../../utils/today');

const { OPEN_STATUSES } = Task;

function followUpTitle(lead) {
  return lead.status === 'new' ? `Contact ${lead.name}` : `Follow up with ${lead.name}`;
}

async function syncLeadFollowUp(leadId) {
  if (!leadId) return;
  const next = await Task.findOne({ leadId, status: { $in: OPEN_STATUSES } }).sort({ date: 1 });
  await Lead.updateOne({ _id: leadId }, { $set: { nextFollowUpAt: next && next.date ? dueDateFor(next.date) : null } });
}

// One open follow-up per lead: scheduling again moves the existing task
// rather than stacking a second one.
async function scheduleFollowUp(lead, dateStr) {
  let task = await Task.findOne({ leadId: lead._id, status: { $in: OPEN_STATUSES } });
  if (task) {
    task.set({ title: followUpTitle(lead), kind: 'daily', repeat: 'once', days: [], date: dateStr, postponedUntil: null });
    await task.save();
  } else {
    task = await Task.create({ title: followUpTitle(lead), kind: 'daily', repeat: 'once', date: dateStr, leadId: lead._id });
  }
  await syncLeadFollowUp(lead._id);
  return task;
}

// Keeps a lead's open follow-up in step with edits to the lead (renamed, or
// first contact made so "Contact" becomes "Follow up").
async function refreshFollowUpTask(lead) {
  await Task.updateMany({ leadId: lead._id, status: { $in: OPEN_STATUSES } }, { $set: { title: followUpTitle(lead) } });
}

// A closed deal needs no more chasing: open follow-ups are skipped (not
// deleted, so the history of what was planned stays). A running timer on one
// is stopped and recorded like any other.
async function closeLeadFollowUps(leadId) {
  const { skipTask } = require('../tasks/taskService'); // required here: taskService requires this module
  const open = await Task.find({ leadId, status: { $in: OPEN_STATUSES } });
  for (const task of open) await skipTask(task);
  await syncLeadFollowUp(leadId);
  return open.length;
}

// The day before the piece goes out, never in the past; null = no date yet.
function contentTaskDay(item) {
  if (!item.scheduledFor) return null;
  const dayBefore = shiftDateString(localDateString(item.scheduledFor), -1);
  const today = todayDateString();
  return dayBefore < today ? today : dayBefore;
}

async function createContentTask(item) {
  const existing = await Task.findOne({ contentId: item._id, status: { $in: OPEN_STATUSES } });
  if (existing) return { task: existing, created: false };
  const day = contentTaskDay(item);
  const task = await Task.create({
    title: `Create ${item.format}: ${item.title}`,
    kind: day ? 'daily' : 'weekly',
    repeat: 'once',
    date: day || todayDateString(),
    contentId: item._id,
  });
  if (['idea', 'planned'].includes(item.status)) {
    item.status = 'ready_for_creation';
    await item.save();
  }
  return { task, created: true };
}

// Call after any status change on a task (REST or chat).
async function onTaskStatusChanged(task) {
  if (task.leadId) {
    if (task.status === 'done') {
      const lead = await Lead.findById(task.leadId);
      if (lead) {
        lead.lastContactedAt = new Date();
        if (lead.status === 'new') lead.status = 'contacted';
        await lead.save();
        await refreshFollowUpTask(lead);
      }
    }
    await syncLeadFollowUp(task.leadId);
  }
  if (task.contentId && task.status === 'done') {
    await ContentItem.updateOne(
      { _id: task.contentId, status: { $in: ['idea', 'planned', 'ready_for_creation'] } },
      { $set: { status: 'created' } }
    );
  }
}

// Call after tasks are deleted, with the deleted task documents.
async function onTasksRemoved(tasks) {
  const leadIds = [...new Set(tasks.filter((t) => t.leadId).map((t) => String(t.leadId)))];
  for (const leadId of leadIds) await syncLeadFollowUp(leadId);
}

module.exports = {
  scheduleFollowUp,
  refreshFollowUpTask,
  syncLeadFollowUp,
  closeLeadFollowUps,
  createContentTask,
  onTaskStatusChanged,
  onTasksRemoved,
};
