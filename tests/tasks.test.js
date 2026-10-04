// Daily/weekly tasks through the real API: CRUD, the one-at-a-time timer
// and its records, completing, postponing, missed days, converting older
// tasks, lead follow-ups, and chat.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const Task = require('../models/Task');
const TimeLog = require('../models/TimeLog');
const Lead = require('../models/Lead');
const { migrateLegacyTasks } = require('../services/tasks/migrateLegacyTasks');
const { todayDateString, shiftDateString, dueDateFor } = require('../utils/today');

before(h.start);
after(h.stop);
beforeEach(h.reset);

const today = () => todayDateString();
const inDays = (n) => shiftDateString(today(), n);
const minutesAgo = (n) => new Date(Date.now() - n * 60 * 1000);

async function create(fields) {
  const res = await h.api('POST', '/tasks', fields);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
const todayLine = async () => (await h.api('GET', '/tasks/today')).body;

// ---------- create / edit / validate ----------

test('creating each kind of task, and what Today shows', async () => {
  const gym = await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });
  await create({ title: 'Tomorrow thing', kind: 'daily', repeat: 'once', date: inDays(1) });
  const room = await create({ title: 'Clean room', kind: 'weekly', repeat: 'once' });

  assert.equal(gym.date, today());
  assert.equal(gym.dueToday, true);
  const summary = await todayLine();
  assert.deepEqual(summary.queue.map((t) => t.title), ['Gym', 'Clean room']); // daily before free time
  assert.equal(summary.stats.dailyTotal, 1);
  assert.equal(summary.stats.weeklyLeft, 1);
  assert.equal(room.kind, 'weekly');
});

test('bad input is refused with a clear message', async () => {
  const cases = [
    [{ kind: 'daily', repeat: 'once' }, /title/],
    [{ title: 'X', kind: 'monthly' }, /daily or weekly/],
    [{ title: 'X', kind: 'daily', repeat: 'weekly' }, /daily task repeats/],
    [{ title: 'X', kind: 'weekly', repeat: 'everyday' }, /weekly task/],
    [{ title: 'X', kind: 'daily', repeat: 'weekdays', days: ['funday'] }, /weekday/],
    [{ title: 'X', kind: 'daily', repeat: 'once', date: inDays(-1) }, /already passed/],
    [{ title: 'X', kind: 'daily', repeat: 'once', date: '2026-02-30' }, /real day/],
  ];
  for (const [body, pattern] of cases) {
    const res = await h.api('POST', '/tasks', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.body.error, pattern);
  }
});

test('editing keeps the schedule unless kind/repeat changes; weekdays are kept in order', async () => {
  const task = await create({ title: 'Swim', kind: 'daily', repeat: 'weekdays', days: ['friday', 'monday', 'monday'] });
  assert.deepEqual(task.days, ['monday', 'friday']);
  await Task.updateOne({ _id: task._id }, { date: inDays(-10) });

  const renamed = (await h.api('PATCH', `/tasks/${task._id}`, { title: 'Swim laps' })).body;
  assert.equal(renamed.date, inDays(-10)); // same schedule, same start
  const switched = (await h.api('PATCH', `/tasks/${task._id}`, { repeat: 'everyday' })).body;
  assert.equal(switched.date, today()); // new schedule starts today: no inherited misses
  assert.equal(switched.missedDays, 0);
});

// ---------- timer ----------

test('one timer at a time: starting another pauses and records the first', async () => {
  const a = await create({ title: 'A', kind: 'daily', repeat: 'everyday' });
  const b = await create({ title: 'B', kind: 'weekly', repeat: 'once' });

  await h.api('POST', `/tasks/${a._id}/start`);
  await Task.updateOne({ _id: a._id }, { timerStartedAt: minutesAgo(10) });
  const res = await h.api('POST', `/tasks/${b._id}/start`);
  assert.deepEqual(res.body.stopped.map((t) => t.title), ['A']);
  assert.ok(res.body.task.timerStartedAt);

  const logs = await TimeLog.find({ taskId: a._id });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].outcome, 'paused');
  assert.ok(logs[0].seconds >= 599 && logs[0].seconds <= 601, `${logs[0].seconds}s`);
  assert.equal((await Task.findById(a._id)).totalSeconds, logs[0].seconds);

  const summary = await todayLine();
  assert.equal(summary.running.title, 'B');
  assert.equal(summary.queue[0].title, 'B'); // the running task leads the line, even a weekly one
  assert.equal(summary.queue[1].title, 'A'); // ...and the one it paused is next, ready to resume
  assert.equal(summary.queue[1].paused, true);
});

test('pause records the stretch; pausing again records nothing', async () => {
  const task = await create({ title: 'Read', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${task._id}/start`);
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(25) });

  const first = await h.api('POST', `/tasks/${task._id}/pause`);
  assert.equal(first.body.log.outcome, 'paused');
  assert.equal(first.body.task.timerStartedAt, null);
  const second = await h.api('POST', `/tasks/${task._id}/stop`); // the old name still pauses
  assert.equal(second.body.log, null);
  assert.equal(await TimeLog.countDocuments(), 1);
  assert.ok((await todayLine()).stats.trackedSecondsToday >= 25 * 60 - 1);
});

// Two taps on different Start buttons, a double-click, chat and the page at
// once: requests that overlap must still leave one timer and one record.
test('starting two tasks at the same moment leaves exactly one timer running', async () => {
  for (let round = 0; round < 5; round += 1) {
    const a = await create({ title: `A${round}`, kind: 'daily', repeat: 'everyday' });
    const b = await create({ title: `B${round}`, kind: 'weekly', repeat: 'once' });
    const results = await Promise.all([h.api('POST', `/tasks/${a._id}/start`), h.api('POST', `/tasks/${b._id}/start`)]);
    results.forEach((r) => assert.equal(r.status, 200, JSON.stringify(r.body)));
    const running = await Task.find({ timerStartedAt: { $ne: null } });
    assert.equal(running.length, 1, `round ${round}: ${running.map((t) => t.title).join(', ')} running`);
    assert.equal((await todayLine()).running.title, running[0].title);
  }
});

test('double-clicking start, pause or complete records each session once', async () => {
  const task = await create({ title: 'Focus', kind: 'daily', repeat: 'everyday' });
  const twice = (action) => Promise.all([1, 2, 3].map(() => h.api('POST', `/tasks/${task._id}/${action}`)));

  await twice('start');
  assert.equal(await Task.countDocuments({ timerStartedAt: { $ne: null } }), 1);
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(20) });
  await twice('pause');
  const stops = await TimeLog.find({ outcome: 'paused' });
  assert.equal(stops.length, 1);
  assert.ok(stops[0].seconds >= 20 * 60 - 1, `${stops[0].seconds}s`);
  const stopped = await Task.findById(task._id);
  assert.equal(stopped.timerStartedAt, null);
  assert.equal(stopped.totalSeconds, stops[0].seconds);

  await h.api('POST', `/tasks/${task._id}/start`);
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(5) });
  await twice('complete');
  const completions = await TimeLog.find({ outcome: 'completed' });
  assert.equal(completions.length, 1);
  const done = await Task.findById(task._id);
  assert.deepEqual(done.doneDates, [today()]);
  assert.equal(done.totalSeconds, stops[0].seconds + completions[0].seconds);

  // A one-off with no timer: two completes at once are still one record.
  const call = await create({ title: 'Call bank', kind: 'weekly', repeat: 'once' });
  await Promise.all([1, 2].map(() => h.api('POST', `/tasks/${call._id}/complete`)));
  assert.equal(await TimeLog.countDocuments({ taskId: call._id, outcome: 'completed' }), 1);
  assert.equal((await Task.findById(call._id)).status, 'done');
});

test('pausing and postponing at the same time logs the session once', async () => {
  const task = await create({ title: 'Draft', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${task._id}/start`);
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(12) });
  await Promise.all([
    h.api('POST', `/tasks/${task._id}/pause`),
    h.api('POST', `/tasks/${task._id}/postpone`, { until: 'later' }),
  ]);
  const logs = await TimeLog.find({ taskId: task._id });
  assert.equal(logs.length, 1, logs.map((l) => l.outcome).join(', '));
  const fresh = await Task.findById(task._id);
  assert.equal(fresh.timerStartedAt, null);
  assert.equal(fresh.totalSeconds, logs[0].seconds);
});

// ---------- pause / resume ----------

test('pause stops the clock at that moment; start resumes from it; completing ends the session', async () => {
  await create({ title: 'Earlier', kind: 'daily', repeat: 'everyday' });
  const task = await create({ title: 'Report', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${task._id}/start`);
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(10) });

  const paused = (await h.api('POST', `/tasks/${task._id}/pause`)).body.task;
  assert.equal(paused.timerStartedAt, null);
  assert.equal(paused.paused, true);
  assert.ok(paused.sessionSeconds >= 599 && paused.sessionSeconds <= 601, `${paused.sessionSeconds}s`);

  // Paused, it stays at the front of the line (ahead of a task queued
  // earlier) and in the top bar, with its clock where it stopped.
  let line = await todayLine();
  assert.equal(line.running, null);
  assert.equal(line.paused.title, 'Report');
  assert.equal(line.paused.sessionSeconds, paused.sessionSeconds);
  assert.deepEqual(line.queue.map((t) => t.title), ['Report', 'Earlier']);

  const resumed = await h.api('POST', `/tasks/${task._id}/start`);
  assert.equal(resumed.body.resumed, true);
  assert.equal(resumed.body.task.paused, false);
  assert.equal(resumed.body.task.sessionSeconds, paused.sessionSeconds); // counts up from here
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(5) });
  const again = (await h.api('POST', `/tasks/${task._id}/pause`)).body.task;
  assert.ok(again.sessionSeconds >= 899 && again.sessionSeconds <= 901, `${again.sessionSeconds}s`);
  assert.equal(await TimeLog.countDocuments({ taskId: task._id, outcome: 'paused' }), 2);
  assert.equal((await Task.findById(task._id)).totalSeconds, again.sessionSeconds);

  // Completing a paused task ends its session; tomorrow it starts at zero.
  const done = (await h.api('POST', `/tasks/${task._id}/complete`)).body.task;
  assert.equal(done.paused, false);
  assert.equal(done.sessionSeconds, 0);
  line = await todayLine();
  assert.equal(line.paused, null);
});

test('a pause from an earlier day has lapsed: Start begins a fresh session', async () => {
  const task = await create({ title: 'Study', kind: 'daily', repeat: 'everyday' });
  await Task.updateOne({ _id: task._id }, { timerPausedAt: new Date(Date.now() - 36 * 60 * 60 * 1000), sessionSeconds: 1200 });
  const before = (await h.api('GET', `/tasks/${task._id}`)).body;
  assert.equal(before.paused, false);
  assert.equal(before.sessionSeconds, 0);
  assert.equal((await todayLine()).paused, null);

  const started = await h.api('POST', `/tasks/${task._id}/start`);
  assert.equal(started.body.resumed, false);
  assert.equal(started.body.task.sessionSeconds, 0);
});

test('postponing or skipping a paused task ends its session', async () => {
  const later = await create({ title: 'Later', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${later._id}/start`);
  await h.api('POST', `/tasks/${later._id}/pause`);
  const moved = (await h.api('POST', `/tasks/${later._id}/postpone`, { until: 'later' })).body.task;
  assert.equal(moved.paused, false);
  assert.equal(moved.sessionSeconds, 0);

  const call = await create({ title: 'Call', kind: 'weekly', repeat: 'once' });
  await h.api('POST', `/tasks/${call._id}/start`);
  await h.chat('pause call', { intent: 'status_update', taskTitle: 'Call', taskStatus: 'stopped' });
  await h.chat('skip call', { intent: 'status_update', taskTitle: 'Call', taskStatus: 'skipped' });
  const skipped = await Task.findById(call._id);
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.timerPausedAt, null);
  assert.equal(skipped.sessionSeconds, 0);
});

test("Today's summary also lists what's postponed and what's done today", async () => {
  const gym = await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });
  const call = await create({ title: 'Call bank', kind: 'weekly', repeat: 'once' });
  await create({ title: 'Read', kind: 'weekly', repeat: 'weekly' });
  const swim = await create({ title: 'Swim', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${gym._id}/complete`);
  await h.api('POST', `/tasks/${call._id}/complete`);
  await h.api('POST', `/tasks/${swim._id}/postpone`, { until: 'tomorrow' });

  const summary = await todayLine();
  assert.deepEqual(summary.queue.map((t) => t.title), ['Read']);
  assert.deepEqual(summary.postponed.map((t) => t.title), ['Swim']);
  assert.deepEqual(summary.done.map((t) => t.title).sort(), ['Call bank', 'Gym']);
  assert.ok(summary.done.every((t) => t.doneToday));
  assert.equal(summary.stats.postponed, 1);
  assert.equal(summary.timezone, 'Asia/Kathmandu');
});

// ---------- complete / reopen ----------

test('completing while the timer runs records it as completed; a repeating task is done for today only', async () => {
  const gym = await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${gym._id}/start`);
  await Task.updateOne({ _id: gym._id }, { timerStartedAt: minutesAgo(30) });

  const res = await h.api('POST', `/tasks/${gym._id}/complete`);
  assert.equal(res.body.log.outcome, 'completed');
  assert.equal(res.body.task.status, 'pending'); // repeating tasks never close
  assert.deepEqual(res.body.task.doneDates, [today()]);
  assert.equal(res.body.task.doneToday, true);
  assert.equal(res.body.task.dueToday, false);

  const summary = await todayLine();
  assert.equal(summary.queue.length, 0);
  assert.equal(summary.stats.dailyDone, 1);
  assert.equal(summary.stats.dailyTotal, 1);
});

test('completing with no timer still leaves a record; reopening removes it', async () => {
  const task = await create({ title: 'Call bank', kind: 'weekly', repeat: 'once' });
  const done = await h.api('POST', `/tasks/${task._id}/complete`);
  assert.equal(done.body.task.status, 'done');
  assert.equal(done.body.log.seconds, 0);
  assert.equal(await TimeLog.countDocuments({ outcome: 'completed' }), 1);

  const reopened = await h.api('POST', `/tasks/${task._id}/reopen`);
  assert.equal(reopened.body.task.status, 'pending');
  assert.equal(await TimeLog.countDocuments(), 0);
});

test('reopening a timed completion keeps the time as a plain stop', async () => {
  const task = await create({ title: 'Write', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${task._id}/start`);
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(15) });
  await h.api('POST', `/tasks/${task._id}/complete`);

  const res = await h.api('POST', `/tasks/${task._id}/reopen`);
  assert.deepEqual(res.body.task.doneDates, []);
  const [log] = await TimeLog.find();
  assert.equal(log.outcome, 'stopped');
  assert.ok(log.seconds >= 899);
  assert.equal((await h.api('POST', `/tasks/${task._id}/reopen`)).status, 400); // not done today anymore
});

// ---------- missed days ----------

test('a daily task not done yesterday stays on Today as one task with its missed count', async () => {
  const gym = await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });
  await Task.updateOne({ _id: gym._id }, { date: inDays(-3), doneDates: [inDays(-3)] });

  let [line] = (await todayLine()).queue;
  assert.equal(line.title, 'Gym');
  assert.equal(line.missedDays, 2); // yesterday and the day before
  const summary = await todayLine();
  assert.equal(summary.stats.missedTasks, 1);
  assert.equal(summary.stats.missedDays, 2);

  await h.api('POST', `/tasks/${gym._id}/complete`); // finishing it clears the backlog
  const after = (await h.api('GET', `/tasks/${gym._id}`)).body;
  assert.equal(after.missedDays, 0);
  assert.equal(after.dueToday, false);
});

// ---------- postpone ----------

test('postpone later: records the session and moves the task to the back of the line', async () => {
  const first = await create({ title: 'First', kind: 'daily', repeat: 'everyday' });
  await create({ title: 'Second', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${first._id}/start`);
  await Task.updateOne({ _id: first._id }, { timerStartedAt: minutesAgo(5) });

  const res = await h.api('POST', `/tasks/${first._id}/postpone`, { until: 'later' });
  assert.equal(res.body.log.outcome, 'postponed');
  assert.deepEqual((await todayLine()).queue.map((t) => t.title), ['Second', 'First']);
});

test('postpone tomorrow: a one-day task moves; a repeating one hides but today still counts as missed', async () => {
  const once = await create({ title: 'Once', kind: 'daily', repeat: 'once' });
  const gym = await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });

  const moved = (await h.api('POST', `/tasks/${once._id}/postpone`, { until: 'tomorrow' })).body.task;
  assert.equal(moved.date, inDays(1));
  assert.equal(moved.dueToday, false);

  const hidden = (await h.api('POST', `/tasks/${gym._id}/postpone`, { until: 'tomorrow' })).body.task;
  assert.equal(hidden.postponed, true);
  assert.equal(hidden.dueToday, true); // still today's task...
  const summary = await todayLine();
  assert.equal(summary.queue.length, 0); // ...but off the line for now
  assert.equal(summary.stats.postponed, 1);

  assert.equal((await h.api('POST', `/tasks/${gym._id}/postpone`, { until: today() })).status, 400);
});

// ---------- records ----------

test('records: list by day range, correct a forgotten timer, delete', async () => {
  const task = await create({ title: 'Study', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${task._id}/start`);
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(60) });
  await h.api('POST', `/tasks/${task._id}/stop`);

  const list = await h.api('GET', `/time-logs?from=${today()}&to=${today()}`);
  assert.equal(list.body.logs.length, 1);
  const [log] = list.body.logs;

  const fixed = await h.api('PATCH', `/time-logs/${log._id}`, { minutes: 45 });
  assert.equal(fixed.body.seconds, 45 * 60);
  assert.equal((await Task.findById(task._id)).totalSeconds, 45 * 60);
  assert.equal((await h.api('PATCH', `/time-logs/${log._id}`, { minutes: -1 })).status, 400);

  await h.api('DELETE', `/time-logs/${log._id}`);
  assert.equal((await Task.findById(task._id)).totalSeconds, 0);
  assert.equal((await h.api('GET', '/time-logs')).body.logs.length, 0);
});

test('deleting a task with its timer running keeps the time in the record', async () => {
  const task = await create({ title: 'Temp', kind: 'weekly', repeat: 'once' });
  await h.api('POST', `/tasks/${task._id}/start`);
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(3) });
  await h.api('DELETE', `/tasks/${task._id}`);
  assert.equal(await Task.countDocuments(), 0);
  const [log] = await TimeLog.find();
  assert.equal(log.title, 'Temp');
  assert.ok(log.seconds >= 179);
});

test('the agenda lists daily tasks on their days, with today carrying the missed ones', async () => {
  const gym = await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });
  await create({ title: 'Dentist', kind: 'daily', repeat: 'once', date: inDays(2) });
  await create({ title: 'Free', kind: 'weekly', repeat: 'once' });
  await Task.updateOne({ _id: gym._id }, { date: inDays(-2) });

  const days = (await h.api('GET', '/tasks/agenda?days=3')).body;
  assert.deepEqual(days.map((d) => d.date), [today(), inDays(1), inDays(2)]);
  assert.deepEqual(days[0].tasks.map((t) => [t.title, t.missedDays]), [['Gym', 2]]);
  assert.deepEqual(days[2].tasks.map((t) => t.title).sort(), ['Dentist', 'Gym']);
});

// ---------- converting older tasks ----------

test('older tasks are converted once, nothing deleted', async () => {
  const col = Task.collection;
  const now = new Date();
  const { insertedId: templateId } = await col.insertOne({
    title: 'Old gym', status: 'template', recurrence: { enabled: true, frequency: 'weekly', days: ['monday', 'thursday'] }, createdAt: now,
  });
  await col.insertMany([
    { title: 'Old gym', status: 'pending', recurrenceTemplateId: templateId, instanceDate: inDays(-1), createdAt: now },
    { title: 'Old gym', status: 'done', recurrenceTemplateId: templateId, instanceDate: inDays(-2), createdAt: now, updatedAt: now },
    { title: 'Report', status: 'pending', deadline: dueDateFor(inDays(-2)), goalId: null, workspace: 'gts', createdAt: now },
    { title: 'Someday', status: 'pending', createdAt: now },
    { title: 'Deferred', status: 'deferred', deferUntil: new Date(Date.now() + 3 * 24 * 3600 * 1000), createdAt: now },
  ]);

  assert.deepEqual(await migrateLegacyTasks(), { converted: 6 });
  assert.deepEqual(await migrateLegacyTasks(), { converted: 0 }); // idempotent

  const byTitle = async (title, filter = {}) => Task.findOne({ title, ...filter });
  const rule = await byTitle('Old gym', { _id: templateId });
  assert.deepEqual([rule.kind, rule.repeat, rule.days, rule.date, rule.status], ['daily', 'weekdays', ['monday', 'thursday'], today(), 'pending']);
  assert.equal(await Task.countDocuments({ title: 'Old gym', status: 'skipped', skipReason: 'migrated' }), 1);
  assert.equal(await Task.countDocuments({ title: 'Old gym', status: 'done' }), 1); // history kept
  const report = await byTitle('Report');
  assert.deepEqual([report.kind, report.date], ['daily', inDays(-2)]);
  assert.equal((await byTitle('Someday')).kind, 'weekly');
  const deferred = await byTitle('Deferred');
  assert.equal(deferred.status, 'pending');
  assert.ok(deferred.postponedUntil > new Date());
  assert.equal(await Task.countDocuments(), 6);
});

// ---------- leads ----------

test('a lead follow-up is a one-day daily task; finishing it marks the lead contacted', async () => {
  const lead = (await h.api('POST', '/leads', { name: 'ABC Academy', followUpOn: today() })).body;
  const task = await Task.findOne({ leadId: lead._id });
  assert.deepEqual([task.title, task.kind, task.repeat, task.date], ['Contact ABC Academy', 'daily', 'once', today()]);
  assert.equal(new Date(lead.nextFollowUpAt).toISOString().slice(0, 10), today());

  await h.api('POST', `/tasks/${task._id}/postpone`, { until: 'tomorrow' });
  assert.equal(new Date((await Lead.findById(lead._id)).nextFollowUpAt).toISOString().slice(0, 10), inDays(1));

  await Task.updateOne({ _id: task._id }, { date: today() });
  await h.api('POST', `/tasks/${task._id}/complete`);
  const after = await Lead.findById(lead._id);
  assert.equal(after.status, 'contacted');
  assert.equal(after.nextFollowUpAt, null);
});

test('closing a lead skips its follow-up and records a running timer', async () => {
  const lead = (await h.api('POST', '/leads', { name: 'XYZ Club', followUpOn: today() })).body;
  const task = await Task.findOne({ leadId: lead._id });
  await h.api('POST', `/tasks/${task._id}/start`);
  await Task.updateOne({ _id: task._id }, { timerStartedAt: minutesAgo(2) });

  await h.api('PATCH', `/leads/${lead._id}`, { status: 'lost' });
  const closed = await Task.findById(task._id);
  assert.equal(closed.status, 'skipped');
  assert.equal(closed.timerStartedAt, null);
  assert.equal(await TimeLog.countDocuments({ taskId: task._id }), 1);
});

// ---------- chat ----------

test('chat: "starting X" starts its timer, "done with X" completes it', async () => {
  await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });
  let res = await h.chat('starting gym', { intent: 'status_update', taskTitle: 'Gym', taskStatus: 'in_progress' });
  assert.match(res.body.reply, /Started the timer on "Gym"/);
  assert.ok((await Task.findOne({ title: 'Gym' })).timerStartedAt);

  res = await h.chat('done with gym', { intent: 'status_update', taskTitle: 'Gym', taskStatus: 'done' });
  assert.match(res.body.reply, /Done: "Gym"/);
  const gym = await Task.findOne({ title: 'Gym' });
  assert.deepEqual(gym.doneDates, [today()]);
  assert.equal(gym.timerStartedAt, null);
});

test('chat: "pause X" pauses at the exact clock, "resume X" carries on', async () => {
  const gym = await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });
  await h.api('POST', `/tasks/${gym._id}/start`);
  await Task.updateOne({ _id: gym._id }, { timerStartedAt: minutesAgo(3) });

  let res = await h.chat('pause gym', { intent: 'status_update', taskTitle: 'Gym', taskStatus: 'stopped' });
  assert.match(res.body.reply, /Paused "Gym" at 03:0\d/);
  res = await h.chat('resume gym', { intent: 'status_update', taskTitle: 'Gym', taskStatus: 'in_progress' });
  assert.match(res.body.reply, /Resumed the timer on "Gym"/);
  const fresh = await Task.findById(gym._id);
  assert.ok(fresh.timerStartedAt);
  assert.ok(fresh.sessionSeconds >= 179);
});

// ---------- notes in chat ----------

const LONG_NOTE =
  'Hello I am Ramesh Beast, I am around 23 years old. I am doing an online business selling custom jerseys. ' +
  'My skills are money stack, full stack developer, and I am getting into and interested in AI agents. ' +
  'I want to grow GTS into the go-to kit maker for every academy in the valley, and this sentence is the very end.';

test('chat: reading a note gives back all of it, word for word', async () => {
  await h.api('POST', '/notes', { title: 'Introduction', content: LONG_NOTE });
  const res = await h.chat('read my introduction note', { intent: 'note', noteAction: 'read', noteTitle: 'Introduction' });
  assert.equal(res.status, 200);
  assert.ok(res.body.reply.includes(LONG_NOTE), res.body.reply);

  // A title that's close but not exact still finds the one matching note.
  const loose = await h.chat('read it', { intent: 'note', noteAction: 'read', noteTitle: 'introduction note' });
  assert.ok(loose.body.reply.includes('this sentence is the very end'), loose.body.reply);
  const none = await h.chat('read my diary', { intent: 'note', noteAction: 'read', noteTitle: 'Diary' });
  assert.match(none.body.reply, /Which note/);
});

test('chat: the AI sees whole notes, the one the message is about first', async () => {
  for (let i = 0; i < 12; i += 1) await h.api('POST', '/notes', { title: `Filler ${i}`, content: 'x'.repeat(900) });
  await h.api('POST', '/notes', { title: 'Introduction', content: LONG_NOTE });
  await h.chat('what does my introduction say about AI?', { intent: 'question', reply: 'AI agents.' });
  const prompt = h.aiCalls[h.aiCalls.length - 1].payload.messages[1].content;
  const notes = prompt.slice(prompt.indexOf('Notes ('));
  assert.ok(notes.includes(LONG_NOTE), 'the whole note is in the prompt');
  assert.ok(notes.indexOf('"Introduction"') < notes.indexOf('"Filler'), 'and it comes first');
  assert.match(notes, /preview only/); // the budget still cuts the rest short, and says so
});

test('chat: new tasks become daily (with a day) or weekly (free time); "once a week" repeats weekly', async () => {
  let res = await h.chat('call dad tomorrow at 5', { intent: 'new_thought', extractedTitle: 'Call dad at 5pm', taskKind: 'daily', taskDayOffset: 1 });
  assert.match(res.body.reply, /daily task for tomorrow/);
  assert.equal((await Task.findOne({ title: 'Call dad at 5pm' })).date, inDays(1));

  res = await h.chat('sometime fix the bike', { intent: 'new_thought', extractedTitle: 'Fix the bike', taskKind: 'weekly' });
  assert.match(res.body.reply, /free-time/);
  assert.equal((await Task.findOne({ title: 'Fix the bike' })).kind, 'weekly');

  res = await h.chat('once a week clean the room', { intent: 'recurring_task', extractedTitle: 'Clean room', recurrenceFrequency: 'weekly', recurrenceDays: [] });
  const room = await Task.findOne({ title: 'Clean room' });
  assert.deepEqual([room.kind, room.repeat], ['weekly', 'weekly']);

  await h.chat('every monday and friday swim', { intent: 'recurring_task', extractedTitle: 'Swim', recurrenceFrequency: 'weekly', recurrenceDays: ['monday', 'friday', 'noday'] });
  const swim = await Task.findOne({ title: 'Swim' });
  assert.deepEqual([swim.kind, swim.repeat, swim.days], ['daily', 'weekdays', ['monday', 'friday']]);
});

test("chat: skipping a repeating task leaves it for tomorrow as missed; plan_day lists today's line", async () => {
  await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });
  await create({ title: 'Read', kind: 'daily', repeat: 'everyday' });
  await create({ title: 'Clean room', kind: 'weekly', repeat: 'once' });

  const skip = await h.chat('skipping gym today', { intent: 'status_update', taskTitle: 'Gym', taskStatus: 'skipped' });
  assert.match(skip.body.reply, /comes back tomorrow as missed/);

  const plan = await h.chat("what's on today", { intent: 'plan_day' });
  assert.match(plan.body.reply, /1\. Read/);
  assert.match(plan.body.reply, /Free time: Clean room/);
  assert.doesNotMatch(plan.body.reply, /Gym/);
});

test('chat: "delete all my tasks" asks first, then deletes only the tasks it counted', async () => {
  await create({ title: 'One', kind: 'weekly', repeat: 'once' });
  await create({ title: 'Two', kind: 'weekly', repeat: 'once' });
  const ask = await h.chat('delete all my tasks', { intent: 'delete_task', deleteScope: 'all' });
  assert.match(ask.body.reply, /Delete all 2 open tasks\?/);
  await create({ title: 'Added meanwhile', kind: 'weekly', repeat: 'once' });
  const done = await h.api('POST', '/messages', { text: 'yes', sessionId: 'test-session' });
  assert.match(done.body.reply, /Deleted 2 open tasks/);
  assert.deepEqual((await Task.find()).map((t) => t.title), ['Added meanwhile']);
});

test('chat: when the AI service fails, the reply says so and nothing changes', async () => {
  const gym = await create({ title: 'Gym', kind: 'daily', repeat: 'everyday' });
  h.setAiResponder(() => {
    throw new Error('rate limited');
  });
  const res = await h.api('POST', '/messages', { text: 'done with gym', sessionId: 'test-session' });
  assert.equal(res.status, 200);
  assert.match(res.body.reply, /AI service/);
  assert.match(res.body.reply, /haven't changed anything/);
  const fresh = await Task.findById(gym._id);
  assert.deepEqual(fresh.doneDates, []);
  assert.equal(await TimeLog.countDocuments(), 0);
});
