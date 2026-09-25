// Connects GTS records (leads, content, products) to ordinary Tasks, so the
// existing priority engine + planner schedule GTS work with no special
// cases. The task is the single source of truth for "what's next":
//   - a lead's nextFollowUpAt only mirrors its pending follow-up task's
//     deadline (syncLeadFollowUp), it's never set independently;
//   - finishing a linked task updates its record (onTaskStatusChanged).

const Task = require('../../models/Task');
const Lead = require('../../models/Lead');
const ContentItem = require('../../models/ContentItem');
const { todayDateString, shiftDateString, localDateString, dueDateFor } = require('../../utils/today');

const IMPACT_BY_PRIORITY = { high: 5, medium: 4, low: 3 };
const EFFORT_BY_FORMAT = { reel: 60, carousel: 45, post: 30, story: 15, blog: 90, article: 90 };
const FOLLOW_UP_MINUTES = 15;

function followUpTitle(lead) {
  return lead.status === 'new' ? `Contact ${lead.name}` : `Follow up with ${lead.name}`;
}

async function syncLeadFollowUp(leadId) {
  if (!leadId) return;
  const next = await Task.findOne({ leadId, status: 'pending' }).sort({ deadline: 1 });
  await Lead.updateOne({ _id: leadId }, { $set: { nextFollowUpAt: next ? next.deadline : null } });
}

// One pending follow-up per lead: scheduling again moves the existing task
// rather than stacking a second one.
async function scheduleFollowUp(lead, dateStr) {
  const deadline = dueDateFor(dateStr);
  let task = await Task.findOne({ leadId: lead._id, status: 'pending' });
  if (task) {
    task.deadline = deadline;
    task.title = followUpTitle(lead);
    await task.save();
  } else {
    task = await Task.create({
      title: followUpTitle(lead),
      workspace: 'gts',
      category: 'sales',
      leadId: lead._id,
      impact: IMPACT_BY_PRIORITY[lead.priority] || 4,
      effortMinutes: FOLLOW_UP_MINUTES,
      estimateSource: 'user',
      deadline,
    });
  }
  await syncLeadFollowUp(lead._id);
  return task;
}

// Keeps a lead's pending follow-up in step with edits to the lead (renamed,
// re-prioritised, or first contact made so "Contact" becomes "Follow up").
async function refreshFollowUpTask(lead) {
  const tasks = await Task.find({ leadId: lead._id, status: 'pending' });
  for (const task of tasks) {
    task.title = followUpTitle(lead);
    task.impact = IMPACT_BY_PRIORITY[lead.priority] || 4;
    await task.save();
  }
}

// A closed deal needs no more chasing: pending follow-ups are skipped (not
// deleted, so the history of what was planned stays).
async function closeLeadFollowUps(leadId) {
  const result = await Task.updateMany({ leadId, status: 'pending' }, { $set: { status: 'skipped' } });
  await syncLeadFollowUp(leadId);
  return result.modifiedCount;
}

// Content is due the day before it's scheduled to go out (never in the
// past); unscheduled content gets no deadline and competes on impact alone.
function contentDeadline(item) {
  if (!item.scheduledFor) return null;
  const dayBefore = shiftDateString(localDateString(item.scheduledFor), -1);
  const today = todayDateString();
  return dueDateFor(dayBefore < today ? today : dayBefore);
}

async function createContentTask(item) {
  const existing = await Task.findOne({ contentId: item._id, status: 'pending' });
  if (existing) return { task: existing, created: false };
  const task = await Task.create({
    title: `Create ${item.format}: ${item.title}`,
    workspace: 'gts',
    category: 'content',
    contentId: item._id,
    impact: 3,
    effortMinutes: EFFORT_BY_FORMAT[item.format] || 30,
    estimateSource: 'user',
    deadline: contentDeadline(item),
  });
  if (['idea', 'planned'].includes(item.status)) {
    item.status = 'ready_for_creation';
    await item.save();
  }
  return { task, created: true };
}

async function createSeoTask(product, missing = []) {
  const existing = await Task.findOne({ productId: product._id, status: 'pending' });
  if (existing) return { task: existing, created: false };
  const task = await Task.create({
    title: `Finish SEO for ${product.name}${missing.length ? ` (${missing.slice(0, 3).join(', ').toLowerCase()})` : ''}`,
    workspace: 'gts',
    category: 'seo',
    productId: product._id,
    impact: 3,
    effortMinutes: 40,
    estimateSource: 'user',
  });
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
  createSeoTask,
  onTaskStatusChanged,
  onTasksRemoved,
  FOLLOW_UP_MINUTES,
};
