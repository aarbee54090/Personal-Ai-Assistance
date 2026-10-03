const cron = require('node-cron');
const Task = require('../models/Task');
const { todayQueue } = require('../services/tasks/schedule');
const { sendReminder } = require('../services/notificationService');
const { todayDateString, startOfLocalDay, localParts } = require('../utils/today');
const env = require('../config/env');

// Waking hours (local) the reminder is allowed to speak in.
const FIRST_HOUR = 8;
const LAST_HOUR = 21;

// Hourly: when no timer is running and a daily task is waiting, nudge the
// next one on Today's line -- capped at maxNudgesPerTaskPerDay (design doc
// Section 6). Never assumes silence means done.
function scheduleReminderCheck() {
  cron.schedule('0 * * * *', async () => {
    const now = new Date();
    const hour = Number(localParts(now).time.slice(0, 2));
    if (hour < FIRST_HOUR || hour > LAST_HOUR) return;

    const open = await Task.find({ status: 'pending' });
    if (open.some((t) => t.timerStartedAt)) return; // already working on something
    const next = todayQueue(open, now).find((t) => t.kind === 'daily');
    if (!next) return;

    const startOfToday = startOfLocalDay(todayDateString(now));
    const nudgedToday = next.lastNudgeAt && next.lastNudgeAt >= startOfToday ? next.nudgeCountToday : 0;
    if (nudgedToday >= env.maxNudgesPerTaskPerDay) return;

    await sendReminder(next);
    next.nudgeCountToday = nudgedToday + 1;
    next.lastNudgeAt = now;
    await next.save();
  });
}

module.exports = scheduleReminderCheck;
