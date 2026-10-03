// Date/timezone edge cases for the date logic and the daily/weekly task
// rules built on it. Pure functions, no database. The user's timezone is Asia/Kathmandu (UTC+5:45, no DST); the
// server's timezone is switched between runs to prove it doesn't matter.

process.env.TZ = 'UTC';
process.env.DEFAULT_TIMEZONE = 'Asia/Kathmandu';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  todayDateString,
  shiftDateString,
  localDateString,
  startOfLocalDay,
  zonedTimeToInstant,
  shiftLocalDays,
} = require('../utils/today');
const schedule = require('../services/tasks/schedule');

const SERVER_TIMEZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'];

function eachServerTimezone(fn) {
  const original = process.env.TZ;
  try {
    for (const tz of SERVER_TIMEZONES) {
      process.env.TZ = tz;
      fn(tz);
    }
  } finally {
    process.env.TZ = original;
  }
}

test('Nepal local midnight is 18:15 UTC the day before, whatever the server timezone', () => {
  eachServerTimezone((tz) => {
    assert.equal(startOfLocalDay('2026-09-30').toISOString(), '2026-09-29T18:15:00.000Z', `server TZ ${tz}`);
    assert.equal(zonedTimeToInstant('2026-09-30', '15:00').toISOString(), '2026-09-30T09:15:00.000Z', `server TZ ${tz}`);
  });
});

test("'today' flips at Nepal midnight, not UTC midnight", () => {
  eachServerTimezone((tz) => {
    // 23:59:59 Nepal on Sep 29 -> still the 29th
    assert.equal(todayDateString(new Date('2026-09-29T18:14:59Z')), '2026-09-29', `server TZ ${tz}`);
    // 00:00 Nepal on Sep 30 -> the 30th, although UTC is still on the 29th
    assert.equal(todayDateString(new Date('2026-09-29T18:15:00Z')), '2026-09-30', `server TZ ${tz}`);
    // 05:44 Nepal on Sep 30 = 23:59 UTC Sep 29: the window the old code got wrong
    assert.equal(todayDateString(new Date('2026-09-29T23:59:00Z')), '2026-09-30', `server TZ ${tz}`);
  });
});

test('calendar-day arithmetic across month, year and leap-day boundaries', () => {
  assert.equal(shiftDateString('2026-09-30', 1), '2026-10-01');
  assert.equal(shiftDateString('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDateString('2028-02-28', 1), '2028-02-29'); // leap year
  assert.equal(shiftDateString('2027-02-28', 1), '2027-03-01'); // not a leap year
  assert.equal(shiftDateString('2026-01-01', -1), '2025-12-31');
});

test('start of a local day at a year boundary', () => {
  assert.equal(startOfLocalDay('2027-01-01').toISOString(), '2026-12-31T18:15:00.000Z');
  assert.equal(localDateString(startOfLocalDay('2027-01-01')), '2027-01-01');
});

test('a DST timezone: local midnight and "same clock time tomorrow" stay correct', () => {
  const ny = 'America/New_York'; // DST starts 2026-03-08 02:00
  assert.equal(startOfLocalDay('2026-03-08', ny).toISOString(), '2026-03-08T05:00:00.000Z'); // EST
  assert.equal(startOfLocalDay('2026-03-09', ny).toISOString(), '2026-03-09T04:00:00.000Z'); // EDT
  // 15:00 EST on Mar 7, moved 2 days -> 15:00 EDT on Mar 9 (47 hours later, not 48)
  const moved = shiftLocalDays(new Date('2026-03-07T20:00:00Z'), 2, ny);
  assert.equal(moved.toISOString(), '2026-03-09T19:00:00.000Z');
});

test('moving a Nepal meeting a day keeps its clock time', () => {
  eachServerTimezone((tz) => {
    const meeting = zonedTimeToInstant('2026-09-30', '15:00');
    assert.equal(shiftLocalDays(meeting, 1).toISOString(), zonedTimeToInstant('2026-10-01', '15:00').toISOString(), `server TZ ${tz}`);
    // Across a month end, and a late-night meeting that is already "tomorrow" in UTC terms
    const late = zonedTimeToInstant('2026-10-31', '23:30');
    assert.equal(shiftLocalDays(late, 1).toISOString(), zonedTimeToInstant('2026-11-01', '23:30').toISOString(), `server TZ ${tz}`);
  });
});

// ---------- daily / weekly task rules ----------

const everyday = (extra = {}) => ({ kind: 'daily', repeat: 'everyday', days: [], date: '2026-09-21', status: 'pending', doneDates: [], ...extra });

test('weeks start on Monday', () => {
  assert.equal(schedule.weekStartOf('2026-09-28'), '2026-09-28'); // Monday
  assert.equal(schedule.weekStartOf('2026-10-04'), '2026-09-28'); // Sunday
  assert.equal(schedule.weekStartOf('2026-10-01'), '2026-09-28'); // Thursday
  assert.equal(schedule.weekStartOf('2027-01-01'), '2026-12-28'); // across a year
});

test('an every-day task: each day since the last completion is one missed day', () => {
  const task = everyday({ doneDates: ['2026-09-27'] });
  assert.equal(schedule.missedDays(task, '2026-09-28'), 0); // done yesterday
  assert.equal(schedule.missedDays(task, '2026-09-30'), 2); // 28th and 29th missed
  assert.equal(schedule.missedDays(everyday(), '2026-09-21'), 0); // starts today
  assert.equal(schedule.missedDays(everyday(), '2026-09-23'), 2); // never done since the 21st
});

test('a weekday task only counts its own days as missed', () => {
  const monWedFri = everyday({ repeat: 'weekdays', days: ['monday', 'wednesday', 'friday'], date: '2026-09-28' });
  assert.equal(schedule.isScheduledOn(monWedFri, '2026-09-29'), false); // Tuesday
  assert.equal(schedule.missedDays(monWedFri, '2026-09-29'), 1); // Monday missed
  assert.equal(schedule.isDueOn(monWedFri, '2026-09-29'), true); // so it's still on Tuesday
  assert.equal(schedule.missedDays(monWedFri, '2026-10-03'), 3); // Mon, Wed, Fri
  const caughtUp = { ...monWedFri, doneDates: ['2026-09-29'] }; // finished the backlog on Tuesday
  assert.equal(schedule.isDueOn(caughtUp, '2026-09-29'), false);
  assert.equal(schedule.isDueOn(caughtUp, '2026-09-30'), true); // Wednesday is its day
  assert.equal(schedule.missedDays(caughtUp, '2026-09-30'), 0);
});

test('a one-day task: hidden before its day, then missed days pile up until done', () => {
  const task = { kind: 'daily', repeat: 'once', days: [], date: '2026-10-02', status: 'pending', doneDates: [] };
  assert.equal(schedule.isDueOn(task, '2026-10-01'), false);
  assert.equal(schedule.isDueOn(task, '2026-10-02'), true);
  assert.equal(schedule.missedDays(task, '2026-10-02'), 0);
  assert.equal(schedule.missedDays(task, '2026-10-05'), 3);
  assert.equal(schedule.isDueOn({ ...task, status: 'done' }, '2026-10-05'), false);
});

test('a weekly repeating task comes back fresh each Monday; a one-off stays until done', () => {
  const weekly = { kind: 'weekly', repeat: 'weekly', days: [], date: '2026-09-21', status: 'pending', doneDates: ['2026-09-30'] };
  assert.equal(schedule.isDueOn(weekly, '2026-10-04'), false); // done Wednesday, still that week
  assert.equal(schedule.isDueOn(weekly, '2026-10-05'), true); // next Monday
  assert.equal(schedule.missedDays(weekly, '2026-10-20'), 0); // free time is never "missed"
  const oneOff = { kind: 'weekly', repeat: 'once', days: [], date: '2026-09-21', status: 'pending', doneDates: [] };
  assert.equal(schedule.isDueOn(oneOff, '2026-12-01'), true);
});

test("a task finished at 23:50 Nepal counts for that day; at 00:05 the next day it's due again", () => {
  eachServerTimezone((tz) => {
    const finishedAt = new Date('2026-09-29T18:05:00Z'); // 23:50 Nepal, Sep 29
    const task = everyday({ doneDates: [todayDateString(finishedAt)] });
    assert.equal(task.doneDates[0], '2026-09-29', `server TZ ${tz}`);
    const justAfterMidnight = new Date('2026-09-29T18:20:00Z'); // 00:05 Nepal, Sep 30 (UTC: still Sep 29)
    const today = todayDateString(justAfterMidnight);
    assert.equal(schedule.isDueOn(task, today), true, `server TZ ${tz}`);
    assert.equal(schedule.missedDays(task, today), 0, `server TZ ${tz}`);
  });
});

test("today's line: the running task first, then daily tasks, then free-time ones", () => {
  const now = new Date('2026-09-30T06:00:00Z');
  const at = (minutes) => new Date(now.getTime() - minutes * 60000);
  const tasks = [
    { title: 'weekly', kind: 'weekly', repeat: 'once', date: '2026-09-20', status: 'pending', doneDates: [], queuedAt: at(500) },
    { title: 'daily late', ...everyday({ queuedAt: at(10) }) },
    { title: 'daily early', ...everyday({ queuedAt: at(100) }) },
    { title: 'running weekly', kind: 'weekly', repeat: 'once', date: '2026-09-20', status: 'pending', doneDates: [], queuedAt: at(1), timerStartedAt: at(5) },
    { title: 'postponed', ...everyday({ queuedAt: at(900), postponedUntil: new Date(now.getTime() + 3600000) }) },
  ];
  assert.deepEqual(schedule.todayQueue(tasks, now).map((t) => t.title), ['running weekly', 'daily early', 'daily late', 'weekly']);
});
