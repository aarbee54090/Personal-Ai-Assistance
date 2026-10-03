# Timezone: every affected location

Written in Phase 0.5 (2026-09-29) for the phase that fixes timezones properly.
**Nothing listed under "Still server-timezone dependent" was changed in Phase 0.5.**

## The rule

The user's timezone is `DEFAULT_TIMEZONE` (`Asia/Kathmandu`, UTC+5:45, no DST),
read as `env.timezone` in `config/env.js`. Any "which day is it" or "what clock
time" decision must use it, never the server's own clock. On your PC the two agree,
so everything looks right. On Render (UTC, unless its `TZ` is set) they differ by
5h45m.

## Measured on the current code

Plan for today with 3h capacity and `WORKDAY_START_HOUR=9`, plus a call at 04:00
and a chat "meeting at 15:00":

| | Server clock UTC (like Render) | Server clock Nepal (your PC) |
|---|---|---|
| Work window | **14:45–17:45** Nepal time | 09:00–12:00 |
| 04:00 call treated as today's commitment | **no** (not carved out of the day) | yes |
| Chat "meeting at 15:00" stored as | **20:45** Nepal time | 15:00 |

Check on Render: if its environment has no `TZ=Asia/Kathmandu`, production behaves like
the left column. Setting `TZ=Asia/Kathmandu` on Render is a stopgap that makes all rows
below behave correctly for a single user in Nepal.

## Already timezone-safe

| Where | What |
|---|---|
| `utils/today.js` `todayDateString`, `localDateString`, `shiftDateString`, `dueDateFor`, `dueDateString` | Use `env.timezone` or pure calendar maths. |
| `utils/today.js` `localParts`, `zonedTimeToInstant`, `startOfLocalDay`, `shiftLocalDays` | **New in 0.5.** Wall-clock ↔ instant in any timezone via `Intl`; DST-safe; tested with server clocks set to UTC, Nepal, New York, UTC+14 and UTC−11 (`tests/timezone.test.js`). **Use these for the fixes below.** |
| `services/taskLifecycle.js` (new) | Defer/move dates, all through the helpers above. |
| `services/recurrenceService.js` | "Today" and the weekday from `env.timezone` (the weekday was already correct; the date now comes from `utils/today`). |
| `jobs/recurringTaskJob.js` | **Changed in 0.5:** runs at 00:01 `env.timezone` (was 00:01 server time = 05:46 Nepal on UTC). |
| `jobs/newsJob.js` | Already passes `{ timezone: env.timezone }`. |
| `controllers/messageController.js` `fmtDateTime`, `fmtMoveDay` | Format in `env.timezone` / as calendar dates. |
| `services/timeExtractor.js` `currentLocalTimeString` | Tells the AI the current time in `env.timezone`. (Parsing its answer is not safe, see below.) |
| `controllers/dashboardController.js`, `services/gts/snapshot.js`, `services/gts/taskLinks.js`, `services/financeService.js` | Use `utils/today`. |
| `scheduleController.js:6`, `dailyPlanner.js:29`, `rescheduler.js:19` `todayDateString` | Correct (`env.timezone`), but duplicate `utils/today`. Replace with the import. |

## Still server-timezone dependent (fix in the timezone phase)

| # | Location | What it does now | Effect on a UTC server | Fix |
|---|---|---|---|---|
| 1 | `services/planner/dailyPlanner.js:37-43` `buildAvailableWindows` | `new Date(\`${dateStr}T00:00:00\`)` then `setHours(workdayStartHour)`: **server** midnight + 9h | Window starts 14:45 Nepal (measured) | `zonedTimeToInstant(dateStr, \`${hh}:00\`)`, then start at the later of that and "now" (audit risk 7) |
| 2 | `services/planner/dailyPlanner.js:45-47` `isToday` | `toLocaleDateString('en-CA')` with no timeZone | Commitments between 00:00 and 05:45 Nepal are "not today" (measured) | `localDateString(date) === dateStr` |
| 3 | `services/planner/rescheduler.js:23-25` `isToday` | Same as #2 | A fixed-vs-fixed conflict in that window is missed | Same as #2 |
| 4 | `services/planner/schedulingEngine.js:19-23` `isHardDeadline` | Deadline's day in server time | Correct on UTC and Nepal servers only by coincidence (deadlines are UTC midnight); wrong on any server west of UTC | `dueDateString(task.deadline) <= dateStr` |
| 5 | `services/timeExtractor.js:69-70` | `new Date('YYYY-MM-DDTHH:mm:ss')` of the AI's local time = **server** time | "meeting at 15:00" stored as 20:45 Nepal (measured) | `zonedTimeToInstant(date, time)` on the parsed parts |
| 6 | `controllers/messageController.js:28-32` `startOfToday` (used at `:110`, chat's "completed today") | Server midnight | "Done today" counts from 05:45 Nepal | `startOfLocalDay(todayDateString())` |
| 7 | `controllers/reviewController.js:52-56` `startOfToday` (used at `:14`, evening review count) | Server midnight | Same as #6 | Same as #6 |
| 8 | `jobs/reminderCheckJob.js:30-33` | Nudge counter resets at server midnight | Resets at 05:45 Nepal | Same as #6 |
| 9 | `jobs/dailyReviewJob.js:5` | Evening review at 20:00 **server** time | Arrives 01:45 Nepal | `{ timezone: env.timezone }` |
| 10 | `jobs/weeklyReviewJob.js:11` (+ `lastRunAt` in memory, line 8) | 18:00 server time; "last run" forgotten on restart | Arrives 23:45 Nepal; may repeat after restarts | `{ timezone }` + store last run in the DB |
| 11 | `jobs/reminderCheckJob.js:16` | Hourly, around the clock | Nudges at night | Quiet hours in `env.timezone` (a product decision) |
| 12 | `config/env.js:8-11` | `workdayStartHour` has no timezone of its own | Read as server time by #1 | Document it as local hour when #1 is fixed |

## Frontend (runs in the browser, so it's in *your* timezone: fine for a user in Nepal)

| Location | Note |
|---|---|
| `frontend/app.js` greeting (`getHours`), `isOverdue`/`dueLabel` (`setHours(0,0,0,0)`), finance month, new `localDateInputValue`/`tomorrowInputValue` | Browser-local; correct as long as the browser's timezone is the user's. |
| `frontend/app.js` task deadline `new Date('YYYY-MM-DD').toISOString()` | UTC midnight of the day, matching `dueDateFor` on the server. Keep. |
| `frontend/gts.js:55-84` `dueDay`/`fmtDay`/`dueInfo` | Already reads due dates as UTC calendar days. Correct. |
| `frontend/app.js` timeline `fmtBlockTime` | Shows real instants in browser time, so it displays #1 and #5 *as they are stored*, which is why the UTC-server problem is visible to the user. |
