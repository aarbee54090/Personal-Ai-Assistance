const cron = require('node-cron');
const Task = require('../models/Task');
const Goal = require('../models/Goal');
const Capacity = require('../models/Capacity');
const { getTopTask } = require('../services/priorityEngine');
const { sendReminder } = require('../services/notificationService');
const { todayDateString } = require('../utils/today');
const env = require('../config/env');

// Checks pending tasks periodically and nudges the current top task --
// capped at maxNudgesPerTaskPerDay (design doc Section 6). Never assumes
// silence means done. Capacity now comes from the Capacity collection,
// set via the frontend, instead of a WhatsApp-reported value.
function scheduleReminderCheck() {
  cron.schedule('0 * * * *', async () => {
    const today = todayDateString();
    const [tasks, goals, capacity] = await Promise.all([
      Task.find({ status: 'pending' }),
      Goal.find({ status: 'active' }),
      Capacity.findOne({ date: today }),
    ]);

    const goalsById = new Map(goals.map((g) => [String(g._id), g]));
    const capacityHours = capacity ? capacity.hours : null;
    const topTask = getTopTask(tasks, goalsById, capacityHours);
    if (!topTask) return;

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const nudgedToday =
      topTask.lastNudgeAt && topTask.lastNudgeAt >= startOfToday ? topTask.nudgeCountToday : 0;

    if (nudgedToday >= env.maxNudgesPerTaskPerDay) return;

    await sendReminder(topTask);
    topTask.nudgeCountToday = nudgedToday + 1;
    topTask.lastNudgeAt = new Date();
    await topTask.save();
  });
}

module.exports = scheduleReminderCheck;
