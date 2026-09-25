const Goal = require('../models/Goal');
const Task = require('../models/Task');
const { normalizeWorkspace, workspaceFilter } = require('../utils/workspace');

exports.createGoal = async (req, res, next) => {
  try {
    const { title, definitionOfDone, weight, timeframeEnd, source, workspace } = req.body;
    const goal = await Goal.create({
      title,
      workspace: normalizeWorkspace(workspace),
      definitionOfDone,
      weight,
      timeframeEnd,
      source: source || 'explicit',
    });
    res.status(201).json(goal);
  } catch (err) {
    next(err);
  }
};

exports.listGoals = async (req, res, next) => {
  try {
    const { status, workspace } = req.query;
    const filter = { ...(status ? { status } : {}), ...(workspace ? workspaceFilter(workspace) : {}) };
    const goals = await Goal.find(filter).sort({ createdAt: -1 });
    res.json(goals);
  } catch (err) {
    next(err);
  }
};

exports.updateWeight = async (req, res, next) => {
  try {
    const { weight } = req.body;
    const goal = await Goal.findByIdAndUpdate(req.params.id, { weight }, { new: true });
    res.json(goal);
  } catch (err) {
    next(err);
  }
};

exports.setStatus = async (req, res, next) => {
  try {
    const { status } = req.body;
    const goal = await Goal.findByIdAndUpdate(req.params.id, { status }, { new: true });
    res.json(goal);
  } catch (err) {
    next(err);
  }
};

// Deleting a goal un-links its tasks (they become standalone) rather than
// deleting them too -- losing task history because its goal was removed
// would be a bigger surprise than the goal removal itself.
exports.deleteGoal = async (req, res, next) => {
  try {
    await Task.updateMany({ goalId: req.params.id }, { $set: { goalId: null } });
    await Goal.findByIdAndDelete(req.params.id);
    res.json({ status: 'deleted' });
  } catch (err) {
    next(err);
  }
};
