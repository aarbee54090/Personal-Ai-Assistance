const Task = require('../models/Task');
const TimeLog = require('../models/TimeLog');
const { sendEveningReview, sendProactiveCheckin } = require('../services/notificationService');
const schedule = require('../services/tasks/schedule');
const { todaySummary } = require('../services/tasks/taskService');
const { fmtDuration } = require('../utils/messageTemplates');
const { todayDateString, shiftDateString } = require('../utils/today');

const TOP_TASKS = 3;

// Daily evening review -- how today's daily tasks went, and what's still
// open (it carries over as missed). Delivered as a Notification.
exports.runEveningReview = async () => {
  const now = new Date();
  const today = todayDateString(now);
  const summary = await todaySummary(now);
  const open = (await Task.find({ status: 'pending', kind: 'daily' }))
    .filter((t) => schedule.isDueOn(t, today))
    .map((t) => ({ title: t.title, missedDays: schedule.missedDays(t, today) }));

  return sendEveningReview({
    dailyDone: summary.stats.dailyDone,
    dailyTotal: summary.stats.dailyTotal,
    trackedSeconds: summary.stats.trackedSecondsToday,
    open,
  });
};

// Weekly review -- the last 7 days of records in one consolidated
// notification instead of separate nags.
exports.runWeeklyReview = async () => {
  const now = new Date();
  const today = todayDateString(now);
  const [logs, open] = await Promise.all([
    TimeLog.find({ date: { $gte: shiftDateString(today, -6), $lte: today } }),
    Task.find({ status: 'pending' }),
  ]);

  const tracked = logs.reduce((sum, l) => sum + l.seconds, 0);
  const sessions = logs.filter((l) => l.seconds > 0).length;
  const completed = logs.filter((l) => l.outcome === 'completed').length;
  const lines = [`Last 7 days: ${fmtDuration(tracked)} tracked over ${sessions} session${sessions === 1 ? '' : 's'}; ${completed} task${completed === 1 ? '' : 's'} completed.`];

  const byTitle = new Map();
  for (const l of logs) byTitle.set(l.title, (byTitle.get(l.title) || 0) + l.seconds);
  const top = [...byTitle].filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).slice(0, TOP_TASKS);
  if (top.length) lines.push(`Most time: ${top.map(([title, s]) => `${title} ${fmtDuration(s)}`).join(', ')}.`);

  const behind = open
    .map((t) => ({ title: t.title, missed: schedule.missedDays(t, today) }))
    .filter((t) => t.missed > 0)
    .sort((a, b) => b.missed - a.missed);
  if (behind.length) {
    lines.push(`Behind: ${behind.map((t) => `${t.title} (missed ${t.missed} day${t.missed === 1 ? '' : 's'})`).join(', ')}.`);
  }

  const weeklyOpen = open.filter((t) => t.kind === 'weekly' && schedule.isDueOn(t, today)).length;
  if (weeklyOpen) lines.push(`${weeklyOpen} free-time task${weeklyOpen === 1 ? '' : 's'} still open this week.`);

  await sendProactiveCheckin(lines.join('\n'));
};
