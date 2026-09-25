const Task = require('../models/Task');
const Goal = require('../models/Goal');
const Capacity = require('../models/Capacity');
const { estimateImpactAndEffort } = require('../services/aiEstimationService');
const { getTopTask, rankTasks } = require('../services/priorityEngine');
const { generateTodaysInstances } = require('../services/recurrenceService');
const patternObserver = require('../services/patternObserver');
const scheduleService = require('../services/planner/scheduleService');
const taskLinks = require('../services/gts/taskLinks');
const { todayDateString } = require('../utils/today');
const { normalizeWorkspace, workspaceFilter } = require('../utils/workspace');

const { TASK_CATEGORIES } = Task;
const normalizeCategory = (value) => (TASK_CATEGORIES.includes(value) ? value : 'general');

// `?workspace=` narrows a list to one workspace; omitting it keeps the old
// everything-at-once behavior.
function workspaceQuery(req) {
  return req.query.workspace ? workspaceFilter(req.query.workspace) : {};
}

// impact/effortMinutes are optional -- if either is omitted, the AI fills in
// just what's missing (matching prior behavior when neither was supplied).
// Supply both yourself for a fully manual task with no AI call at all.
//
// `recurrence` mirrors what the chat's recurring_task intent already does
// (services/recurrenceService.js): passing { enabled: true, frequency, days }
// creates a template (status forced to 'template', not ranked/scheduled
// itself) and immediately generates today's instance if it already
// qualifies, same as the chat flow.
//
// `workspace` falls back to the linked goal's workspace, then to personal.
exports.createTask = async (req, res, next) => {
  try {
    const { title, goalId, deadline, impact, effortMinutes, energyRequired, status, recurrence, workspace, category } =
      req.body;

    const goal = goalId ? await Goal.findById(goalId) : null;

    let finalImpact = impact;
    let finalEffortMinutes = effortMinutes;
    let estimateSource = 'user';

    if (finalImpact === undefined || finalEffortMinutes === undefined) {
      const estimated = await estimateImpactAndEffort(title, goal);
      if (finalImpact === undefined) finalImpact = estimated.impact;
      if (finalEffortMinutes === undefined) finalEffortMinutes = estimated.effortMinutes;
      estimateSource = 'ai';
    }

    const isRecurring = recurrence && recurrence.enabled;

    const task = await Task.create({
      title,
      workspace: normalizeWorkspace(workspace || (goal && goal.workspace)),
      category: normalizeCategory(category),
      goalId: goalId || null,
      deadline,
      impact: finalImpact,
      effortMinutes: finalEffortMinutes,
      energyRequired: energyRequired || null,
      estimateSource,
      status: isRecurring ? 'template' : status || 'pending',
      recurrence: isRecurring ? recurrence : undefined,
    });

    if (goal) {
      goal.lastTouchedAt = new Date();
      await goal.save();
    }

    if (isRecurring) {
      await generateTodaysInstances();
      await scheduleService.recalculateForToday();
    }

    res.status(201).json(task);
  } catch (err) {
    next(err);
  }
};

exports.getOne = async (req, res, next) => {
  try {
    const task = await Task.findById(req.params.id);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    res.json(task);
  } catch (err) {
    next(err);
  }
};

exports.listAll = async (req, res, next) => {
  try {
    const { status } = req.query;
    const filter = { ...(status ? { status } : {}), ...workspaceQuery(req) };
    const tasks = await Task.find(filter).sort({ createdAt: -1 });
    res.json(tasks);
  } catch (err) {
    next(err);
  }
};

exports.updateStatus = async (req, res, next) => {
  try {
    const { status } = req.body;
    const task = await Task.findById(req.params.id);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    if (status === 'deferred') task.rescheduleCount += 1;
    task.status = status;
    await task.save();
    await taskLinks.onTaskStatusChanged(task); // e.g. a finished follow-up marks its lead contacted

    if (status === 'done') {
      await patternObserver.recordCompletion(task);
      await scheduleService.recalculateForToday();
    } else if (status === 'deferred') {
      const goal = task.goalId ? await Goal.findById(task.goalId) : null;
      await patternObserver.checkRescheduleThreshold(task, goal);
      await scheduleService.recalculateForToday();
    }

    res.json(task);
  } catch (err) {
    next(err);
  }
};

// General-purpose manual edit of any task field. Deliberately excludes
// `status` -- that stays behind PATCH /:id/status so completion/reschedule
// side effects (patternObserver, schedule recalculation) can't be bypassed
// by editing status through here instead.
exports.updateTask = async (req, res, next) => {
  try {
    const {
      title,
      goalId,
      impact,
      effortMinutes,
      energyRequired,
      deadline,
      fixedStart,
      fixedEnd,
      recurrence,
      workspace,
      category,
    } = req.body;
    const update = {};
    if (title !== undefined) update.title = title;
    if (workspace !== undefined) update.workspace = normalizeWorkspace(workspace);
    if (category !== undefined) update.category = normalizeCategory(category);
    if (goalId !== undefined) update.goalId = goalId || null;
    if (impact !== undefined) update.impact = impact;
    if (effortMinutes !== undefined) update.effortMinutes = effortMinutes;
    if (energyRequired !== undefined) update.energyRequired = energyRequired;
    if (deadline !== undefined) update.deadline = deadline ? new Date(deadline) : null;
    if (fixedStart !== undefined) update.fixedStart = fixedStart ? new Date(fixedStart) : null;
    if (fixedEnd !== undefined) update.fixedEnd = fixedEnd ? new Date(fixedEnd) : null;
    if (recurrence !== undefined) update.recurrence = recurrence;

    const task = await Task.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!task) return res.status(404).json({ error: 'Task not found' });

    if (task.goalId) {
      await Goal.findByIdAndUpdate(task.goalId, { lastTouchedAt: new Date() });
    }
    if (recurrence !== undefined && recurrence.enabled) {
      await generateTodaysInstances();
    }
    if (task.leadId && deadline !== undefined) await taskLinks.syncLeadFollowUp(task.leadId);
    await scheduleService.recalculateForToday();

    res.json(task);
  } catch (err) {
    next(err);
  }
};

exports.deleteTask = async (req, res, next) => {
  try {
    const task = await Task.findByIdAndDelete(req.params.id);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    await taskLinks.onTasksRemoved([task]);
    await scheduleService.recalculateForToday();
    res.json({ status: 'deleted' });
  } catch (err) {
    next(err);
  }
};

exports.listPending = async (req, res, next) => {
  try {
    const tasks = await Task.find({ status: 'pending', ...workspaceQuery(req) });
    res.json(tasks);
  } catch (err) {
    next(err);
  }
};

exports.getTop = async (req, res, next) => {
  try {
    const today = todayDateString();
    const [tasks, goals, capacity] = await Promise.all([
      Task.find({ status: 'pending', ...workspaceQuery(req) }),
      Goal.find({ status: 'active' }),
      Capacity.findOne({ date: today }),
    ]);

    const goalsById = new Map(goals.map((g) => [String(g._id), g]));
    const capacityHours = capacity ? capacity.hours : null;
    const top = getTopTask(tasks, goalsById, capacityHours);

    res.json({ topTask: top, capacityHours });
  } catch (err) {
    next(err);
  }
};

exports.listRanked = async (req, res, next) => {
  try {
    const today = todayDateString();
    const [tasks, goals, capacity] = await Promise.all([
      Task.find({ status: 'pending', ...workspaceQuery(req) }),
      Goal.find({ status: 'active' }),
      Capacity.findOne({ date: today }),
    ]);

    const goalsById = new Map(goals.map((g) => [String(g._id), g]));
    const capacityHours = capacity ? capacity.hours : null;
    const ranked = rankTasks(tasks, goalsById, capacityHours);

    res.json(ranked.map((r) => ({ task: r.task, score: r.score })));
  } catch (err) {
    next(err);
  }
};
