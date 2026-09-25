// Generates today's task instance from each active recurring template,
// on demand -- never pre-generates a year's worth. Called by the daily
// cron job (jobs/recurringTaskJob.js) and once at server boot (in case the
// server wasn't running at the scheduled time), and safe to call more than
// once per day: instanceDate makes it idempotent.

const Task = require('../models/Task');
const env = require('../config/env');

const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function todayDateString() {
  return new Date().toLocaleDateString('en-CA', { timeZone: env.timezone });
}

function todayWeekdayName() {
  return new Date().toLocaleString('en-US', { timeZone: env.timezone, weekday: 'long' }).toLowerCase();
}

function isActiveToday(template, weekday) {
  if (template.recurrence.frequency === 'daily') return true;
  if (template.recurrence.frequency === 'weekly') return template.recurrence.days.includes(weekday);
  return false;
}

async function generateTodaysInstances() {
  const dateStr = todayDateString();
  const weekday = todayWeekdayName();

  const templates = await Task.find({ status: 'template', 'recurrence.enabled': true });
  const created = [];

  for (const template of templates) {
    if (!isActiveToday(template, weekday)) continue;

    const existing = await Task.findOne({ recurrenceTemplateId: template._id, instanceDate: dateStr });
    if (existing) continue;

    const instance = await Task.create({
      title: template.title,
      workspace: template.workspace,
      category: template.category,
      goalId: template.goalId,
      impact: template.impact,
      effortMinutes: template.effortMinutes,
      energyRequired: template.energyRequired,
      estimateSource: template.estimateSource,
      status: 'pending',
      recurrenceTemplateId: template._id,
      instanceDate: dateStr,
    });
    created.push(instance);
  }

  return created;
}

module.exports = { generateTodaysInstances, WEEKDAY_NAMES };
