const mongoose = require('mongoose');
const Task = require('../models/Task');
const TimeLog = require('../models/TimeLog');
const { httpError, isDateString } = require('../services/gts/sanitize');
const { todayDateString, shiftDateString } = require('../utils/today');

const MAX_RANGE_DAYS = 366;
const MAX_MINUTES = 24 * 60;

async function findLog(id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Record not found');
  const log = await TimeLog.findById(id);
  if (!log) throw httpError(404, 'Record not found');
  return log;
}

// Keeps the task's running total in step when a record changes. Applied as
// an increment, so a timer stopping at the same moment isn't overwritten.
async function adjustTaskTotal(log, deltaSeconds) {
  if (!log.taskId || !deltaSeconds) return;
  await Task.updateOne({ _id: log.taskId }, { $inc: { totalSeconds: deltaSeconds } });
  await Task.updateOne({ _id: log.taskId, totalSeconds: { $lt: 0 } }, { $set: { totalSeconds: 0 } });
}

// `?from=YYYY-MM-DD&to=YYYY-MM-DD` (local days, inclusive); default: the last
// 7 days. Newest first.
exports.listLogs = async (req, res, next) => {
  try {
    const today = todayDateString();
    const to = isDateString(req.query.to) ? req.query.to : today;
    const from = isDateString(req.query.from) ? req.query.from : shiftDateString(to, -6);
    if (from > to) throw httpError(400, "'from' must be on or before 'to'.");
    if (shiftDateString(from, MAX_RANGE_DAYS) < to) throw httpError(400, 'Pick a range of a year or less.');
    const logs = await TimeLog.find({ date: { $gte: from, $lte: to } }).sort({ startedAt: -1 }).limit(2000);
    res.json({ from, to, logs });
  } catch (err) {
    next(err);
  }
};

// { minutes } -- for a timer that was left running by mistake.
exports.updateLog = async (req, res, next) => {
  try {
    const log = await findLog(req.params.id);
    const minutes = Number(req.body && req.body.minutes);
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_MINUTES) {
      throw httpError(400, 'Minutes must be between 0 and 1440.');
    }
    const seconds = Math.round(minutes * 60);
    const delta = seconds - log.seconds;
    log.seconds = seconds;
    log.endedAt = new Date(log.startedAt.getTime() + seconds * 1000);
    await log.save();
    await adjustTaskTotal(log, delta);
    res.json(log);
  } catch (err) {
    next(err);
  }
};

// Removes the record and its time from the task's total. Doesn't reopen a
// completed task -- that's the task's own Reopen.
exports.deleteLog = async (req, res, next) => {
  try {
    const log = await findLog(req.params.id);
    await log.deleteOne();
    await adjustTaskTotal(log, -log.seconds);
    res.json({ status: 'deleted' });
  } catch (err) {
    next(err);
  }
};
