const Schedule = require('../models/Schedule');
const scheduleService = require('../services/planner/scheduleService');
const rescheduler = require('../services/planner/rescheduler');
const env = require('../config/env');

function todayDateString() {
  return new Date().toLocaleDateString('en-CA', { timeZone: env.timezone });
}

// Read-only: whatever was last generated, without recomputing.
exports.getToday = async (req, res, next) => {
  try {
    const schedule = await Schedule.findOne({ date: todayDateString() });
    if (!schedule) {
      return res.json({ date: todayDateString(), availableWindows: [], blocks: [], unscheduled: [], generatedAt: null });
    }
    res.json(await scheduleService.withTaskTitles(schedule));
  } catch (err) {
    next(err);
  }
};

// "Plan my day" -- recomputes from current tasks/goals/capacity and persists.
exports.recalculateToday = async (req, res, next) => {
  try {
    const schedule = await scheduleService.recalculateForToday();
    res.json(await scheduleService.withTaskTitles(schedule));
  } catch (err) {
    next(err);
  }
};

// Insert a fixed-time commitment (e.g. a meeting) into today, carve it out
// of availability, re-run the planner, and return what moved as a result.
exports.insertFixedCommitment = async (req, res, next) => {
  try {
    const { title, start, end, workspace } = req.body;
    if (!title || !start || !end) {
      return res.status(400).json({ error: 'title, start, and end are required' });
    }
    const result = await rescheduler.insertFixedCommitment({
      title,
      start: new Date(start),
      end: new Date(end),
      workspace,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
};
