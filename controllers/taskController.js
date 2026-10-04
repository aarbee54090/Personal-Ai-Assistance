const mongoose = require('mongoose');
const Task = require('../models/Task');
const taskService = require('../services/tasks/taskService');
const { describeTask } = require('../services/tasks/schedule');
const { httpError } = require('../services/gts/sanitize');

async function findTask(id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Task not found');
  const task = await Task.findById(id);
  if (!task) throw httpError(404, 'Task not found');
  return task;
}

// Every task, newest first, each with where it stands today (missed days,
// done today, running seconds...). `?status=pending|done|skipped` narrows it.
exports.listTasks = async (req, res, next) => {
  try {
    const filter = Task.TASK_STATUSES.includes(req.query.status) ? { status: req.query.status } : {};
    const now = new Date();
    const tasks = await Task.find(filter).sort({ createdAt: -1 });
    res.json(tasks.map((t) => describeTask(t, now)));
  } catch (err) {
    next(err);
  }
};

// Today's line (what the Today page shows one at a time) and its numbers.
exports.getToday = async (req, res, next) => {
  try {
    res.json(await taskService.todaySummary());
  } catch (err) {
    next(err);
  }
};

// `?days=7`: the daily tasks on each day from today.
exports.getAgenda = async (req, res, next) => {
  try {
    res.json(await taskService.agenda(req.query.days));
  } catch (err) {
    next(err);
  }
};

exports.getOne = async (req, res, next) => {
  try {
    res.json(describeTask(await findTask(req.params.id)));
  } catch (err) {
    next(err);
  }
};

// { title, notes, kind: 'daily'|'weekly', repeat, days, date } -- see
// models/Task.js for which repeat goes with which kind.
exports.createTask = async (req, res, next) => {
  try {
    const task = await taskService.createTask(req.body || {});
    res.status(201).json(describeTask(task));
  } catch (err) {
    next(err);
  }
};

exports.updateTask = async (req, res, next) => {
  try {
    const task = await taskService.updateTask(await findTask(req.params.id), req.body || {});
    res.json(describeTask(task));
  } catch (err) {
    next(err);
  }
};

exports.deleteTask = async (req, res, next) => {
  try {
    await taskService.deleteTask(await findTask(req.params.id));
    res.json({ status: 'deleted' });
  } catch (err) {
    next(err);
  }
};

// Starts the timer, or resumes it if the task was paused today (`resumed`).
// Any other running timer is paused (`stopped` lists them).
exports.startTimer = async (req, res, next) => {
  try {
    const { task, stopped, resumed } = await taskService.startTimer(await findTask(req.params.id));
    res.json({ task: describeTask(task), stopped: stopped.map((t) => ({ _id: t._id, title: t.title })), resumed });
  } catch (err) {
    next(err);
  }
};

// Pauses at this exact moment; Start resumes from the same clock.
exports.pauseTimer = async (req, res, next) => {
  try {
    const { task, log } = await taskService.pauseTimer(await findTask(req.params.id));
    res.json({ task: describeTask(task), log });
  } catch (err) {
    next(err);
  }
};

exports.completeTask = async (req, res, next) => {
  try {
    const { task, log } = await taskService.completeTask(await findTask(req.params.id));
    res.json({ task: describeTask(task), log });
  } catch (err) {
    next(err);
  }
};

exports.reopenTask = async (req, res, next) => {
  try {
    const { task } = await taskService.reopenTask(await findTask(req.params.id));
    res.json({ task: describeTask(task) });
  } catch (err) {
    next(err);
  }
};

// { until: 'later' | 'tomorrow' | 'YYYY-MM-DD' }, default 'later'.
exports.postponeTask = async (req, res, next) => {
  try {
    const until = (req.body && req.body.until) || 'later';
    const { task, log, day } = await taskService.postponeTask(await findTask(req.params.id), until);
    res.json({ task: describeTask(task), log, day });
  } catch (err) {
    next(err);
  }
};
