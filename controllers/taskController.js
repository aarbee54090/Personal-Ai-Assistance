const Task = require('../models/Task');
const Goal = require('../models/Goal');
const Capacity = require('../models/Capacity');
const { estimateImpactAndEffort } = require('../services/aiEstimationService');
const { getTopTask, rankTasks } = require('../services/priorityEngine');

exports.createTask = async (req, res, next) => {
  try {
    const { title, goalId, deadline } = req.body;

    const goal = goalId ? await Goal.findById(goalId) : null;
    const { impact, effort } = await estimateImpactAndEffort(title, goal);

    const task = await Task.create({ title, goalId: goalId || null, deadline, impact, effort });

    if (goal) {
      goal.lastTouchedAt = new Date();
      await goal.save();
    }

    res.status(201).json(task);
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

    res.json(task);
  } catch (err) {
    next(err);
  }
};

// General-purpose update -- currently used for reassigning a task's goal
// (e.g. moving it from standalone to a goal, or between goals) and/or
// editing its title. Kept separate from updateStatus so status changes
// stay a single clear action.
exports.updateTask = async (req, res, next) => {
  try {
    const { title, goalId } = req.body;
    const update = {};
    if (title !== undefined) update.title = title;
    if (goalId !== undefined) update.goalId = goalId || null;

    const task = await Task.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!task) return res.status(404).json({ error: 'Task not found' });

    if (task.goalId) {
      await Goal.findByIdAndUpdate(task.goalId, { lastTouchedAt: new Date() });
    }

    res.json(task);
  } catch (err) {
    next(err);
  }
};

exports.deleteTask = async (req, res, next) => {
  try {
    await Task.findByIdAndDelete(req.params.id);
    res.json({ status: 'deleted' });
  } catch (err) {
    next(err);
  }
};

exports.listPending = async (req, res, next) => {
  try {
    const tasks = await Task.find({ status: 'pending' });
    res.json(tasks);
  } catch (err) {
    next(err);
  }
};

exports.getTop = async (req, res, next) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const [tasks, goals, capacity] = await Promise.all([
      Task.find({ status: 'pending' }),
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
    const today = new Date().toISOString().slice(0, 10);
    const [tasks, goals, capacity] = await Promise.all([
      Task.find({ status: 'pending' }),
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
