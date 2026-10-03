// One-time conversion of tasks from the old planner (goals, workspaces,
// recurring templates with one copy per day, deferral) to daily/weekly
// tasks. Runs at server start and only touches tasks that have no `kind`
// yet, so running it again does nothing. Nothing is deleted:
//   - a recurring rule becomes a repeating daily task, starting today (no
//     backlog of misses from before the change);
//   - its old per-day copies: finished ones stay as history, open ones are
//     closed (skipReason 'migrated') -- the repeating task replaces them;
//   - a task with a deadline or a fixed time becomes a one-day daily task on
//     that day (an old deadline shows as missed days, like any late task);
//   - any other task becomes a weekly (free-time) task;
//   - a deferred task comes back on the day it was deferred to.
// Old fields (goalId, workspace, impact, ...) are left in place, unused.
// Raw collection updates: the old statuses aren't valid in the new model.

const Task = require('../../models/Task');
const { todayDateString, localDateString, dueDateString } = require('../../utils/today');

const WEEKDAYS = Task.WEEKDAYS;

function convertTemplate(t, today, doneToday) {
  const r = t.recurrence || {};
  const days = (r.days || []).filter((d) => WEEKDAYS.includes(d));
  if (r.enabled && r.frequency === 'daily') {
    return { kind: 'daily', repeat: 'everyday', days: [], date: today, status: 'pending', doneDates: doneToday ? [today] : [] };
  }
  if (r.enabled && r.frequency === 'weekly' && days.length) {
    return { kind: 'daily', repeat: 'weekdays', days, date: today, status: 'pending', doneDates: doneToday ? [today] : [] };
  }
  return { kind: 'daily', repeat: 'once', days: [], date: today, status: 'skipped', skipReason: 'migrated', doneDates: [] };
}

function convertInstance(t, now) {
  const open = ['pending', 'deferred'].includes(t.status);
  return {
    kind: 'daily',
    repeat: 'once',
    days: [],
    date: t.instanceDate || localDateString(t.createdAt || now),
    status: open ? 'skipped' : t.status,
    skipReason: open ? 'migrated' : t.skipReason || null,
    doneDates: [],
  };
}

function convertOneOff(t, now) {
  const day = t.fixedStart ? localDateString(t.fixedStart) : t.deadline ? dueDateString(t.deadline) : null;
  const fields = {
    kind: day ? 'daily' : 'weekly',
    repeat: 'once',
    days: [],
    date: day || localDateString(t.createdAt || now),
    status: ['pending', 'done', 'skipped'].includes(t.status) ? t.status : 'pending',
    doneDates: [],
  };
  if (t.status === 'deferred') {
    fields.status = 'pending';
    const until = t.deferUntil ? new Date(t.deferUntil) : null;
    if (until && until > now) {
      const backOn = localDateString(until);
      if (fields.kind === 'daily') fields.date = backOn > fields.date ? backOn : fields.date;
      else fields.postponedUntil = until;
    }
  }
  return fields;
}

async function migrateLegacyTasks(now = new Date()) {
  const collection = Task.collection;
  const legacy = await collection.find({ kind: { $exists: false } }).toArray();
  if (!legacy.length) return { converted: 0 };

  const today = todayDateString(now);
  const doneTodayByTemplate = new Set(
    legacy
      .filter((t) => t.recurrenceTemplateId && t.instanceDate === today && t.status === 'done')
      .map((t) => String(t.recurrenceTemplateId))
  );

  for (const t of legacy) {
    let fields;
    if (t.status === 'template') fields = convertTemplate(t, today, doneTodayByTemplate.has(String(t._id)));
    else if (t.recurrenceTemplateId) fields = convertInstance(t, now);
    else fields = convertOneOff(t, now);

    await collection.updateOne(
      { _id: t._id },
      {
        $set: {
          notes: '',
          postponedUntil: null,
          timerStartedAt: null,
          totalSeconds: 0,
          queuedAt: t.createdAt || now,
          completedAt: fields.status === 'done' ? t.updatedAt || now : null,
          ...fields,
        },
      }
    );
  }
  return { converted: legacy.length };
}

module.exports = { migrateLegacyTasks };
