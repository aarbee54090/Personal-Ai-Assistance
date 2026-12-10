const mongoose = require('mongoose');

// Two kinds of task, both created and edited by hand:
//   daily  -- has to be done on its day. `repeat` picks the days:
//             'once'     one day (`date`)
//             'everyday' every day from `date` on
//             'weekdays' the weekdays in `days`, from `date` on
//             A day that passes without it being done is "missed"; the task
//             stays on Today with a missed count until it's finished.
//   weekly -- free-time work, done whenever there's room:
//             'once'     stays on the list until it's done
//             'weekly'   comes back fresh every week (weeks start Monday)
// Which tasks show on which day is worked out in services/tasks/schedule.js.
const TASK_KINDS = ['daily', 'weekly'];
const REPEATS_BY_KIND = {
  daily: ['once', 'everyday', 'weekdays'],
  weekly: ['once', 'weekly'],
};
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const TASK_STATUSES = ['pending', 'done', 'skipped'];
// A repeating task keeps this many completion days -- plenty for streaks and
// the last completion, without the array growing forever.
const MAX_DONE_DATES = 400;

const taskSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    notes: { type: String, default: '' },
    // Optional per-task countdown target, stored in minutes (0 disables it).
    durationMinutes: { type: Number, min: 0, max: 1440, default: 0 },
    kind: { type: String, enum: TASK_KINDS, default: 'weekly' },
    repeat: { type: String, enum: ['once', 'everyday', 'weekdays', 'weekly'], default: 'once' },
    days: { type: [String], default: [] },
    // 'YYYY-MM-DD' (local). A one-day daily task's day; for anything that
    // repeats, the first day it counts -- nothing before it is ever missed.
    date: { type: String, default: null },
    // Repeating tasks only: local days it was finished, oldest first. A
    // one-off task is finished by `status: 'done'` instead.
    doneDates: { type: [String], default: [] },
    // 'skipped' closes a one-off task without doing it (e.g. a follow-up for
    // a lead that was since won). Repeating tasks stay 'pending' -- their
    // progress is doneDates.
    status: { type: String, enum: TASK_STATUSES, default: 'pending' },
    completedAt: { type: Date, default: null },
    // Postponed: off Today until this instant.
    postponedUntil: { type: Date, default: null },
    // Place in Today's line, oldest first; "postpone to later today" moves it
    // to the back by setting it to now.
    queuedAt: { type: Date, default: Date.now },
    // Set while the timer runs. Stopping it (pausing, completing,
    // postponing) writes a TimeLog and adds to totalSeconds.
    timerStartedAt: { type: Date, default: null },
    totalSeconds: { type: Number, default: 0 },
    // A session runs from Start until the task is completed, postponed or
    // skipped, and can be paused and resumed in between. `sessionSeconds` is
    // what it had before the running stretch -- where the clock resumes
    // from. Set while paused: `timerPausedAt`. A pause only lasts the day
    // it was made; the next day starts a fresh session.
    timerPausedAt: { type: Date, default: null },
    sessionSeconds: { type: Number, default: 0 },
    // Set when the task was created from a lead or a content item, so
    // finishing it can update that record (services/gts/taskLinks.js).
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null },
    contentId: { type: mongoose.Schema.Types.ObjectId, ref: 'ContentItem', default: null },
    skipReason: { type: String, default: null },
    nudgeCountToday: { type: Number, default: 0 },
    lastNudgeAt: { type: Date, default: null },
  },
  { timestamps: true }
);

taskSchema.index({ status: 1 });
taskSchema.index({ timerStartedAt: 1 });

// Work that still belongs to its lead/content item. Used wherever a GTS
// record looks for "its" open task.
const OPEN_STATUSES = ['pending'];

module.exports = mongoose.model('Task', taskSchema);
module.exports.TASK_KINDS = TASK_KINDS;
module.exports.REPEATS_BY_KIND = REPEATS_BY_KIND;
module.exports.WEEKDAYS = WEEKDAYS;
module.exports.TASK_STATUSES = TASK_STATUSES;
module.exports.OPEN_STATUSES = OPEN_STATUSES;
module.exports.MAX_DONE_DATES = MAX_DONE_DATES;
