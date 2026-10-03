# Personal AI Assistant — Backend (MVC, REST API)

Node.js/Express + MongoDB backend: daily/weekly tasks with a timer and a
record of every session, a message classifier (with real conversational
replies), notes, finance, the Intelligence news feed, leads and content,
notifications, and scheduled daily/weekly reviews. Pure REST API with CORS
enabled — pairs with the separate
`personal-ai-assistant-frontend` project, which runs on its own port.

## Structure (MVC)

```
config/          Environment + DB connection setup
models/          Task, TimeLog, Message, Notification, Note, Transaction,
                 Lead, ContentItem, BusinessProfile, News*, User, AuthSession
controllers/     Request handlers, one per resource + the message pipeline
services/        tasks/ (day rules, timer, conversion of older tasks),
                 classifier, notifications, gts/ (leads, content),
                 news/, and ai/ (the multi-provider AI router)
routes/          Express route definitions, mounted in app.js
middleware/      Error handling
jobs/            node-cron schedules: daily review, weekly review, reminders
utils/           Message templates, logger
postman/         Collection + environment for testing every endpoint
app.js           Express app (routes + middleware) -- no static serving
server.js        Entry point: connects DB, starts scheduler, listens
```

## Running alongside the frontend

This backend and the `personal-ai-assistant-frontend` project are two
separate Node processes on two separate ports:

```bash
# in personal-ai-assistant-backend/
cp .env.example .env      # fill in MONGO_URI + AI provider keys
npm install
npm run dev               # http://localhost:3000

# in personal-ai-assistant-frontend/ (separate terminal)
npm install
npm run dev               # http://localhost:5173
```

The frontend's dev server (`http://localhost:5173` or `http://127.0.0.1:5173`)
is allowed by CORS out of the box; nothing to configure locally. You do
need an account before the app will let you in (see Authentication below).

## Authentication (Phase 1A)

Every `/api` route needs a signed-in session, except `POST /api/auth/login`
and `POST /api/auth/logout`. `GET /health` stays public. Design and security
decisions: `docs/phase-1a-auth.md`.

**How it works.** `POST /api/auth/login { email, password }` checks the
password (scrypt hash) and creates a server-side session. The browser gets
it as an **HttpOnly, SameSite=Lax cookie** (Secure in production); the
database stores only a SHA-256 hash of the token. Sessions last 30 days and
are extended while in use. `POST /api/auth/logout` deletes the session.
`GET /api/auth/me` returns `{ user: { _id, email, name } }` or 401. A wrong
email and a wrong password get the same 401; 10 failed attempts from one IP
within 15 minutes get 429. State-changing requests from other sites get 403.

**Create the account** (there is no signup page), from `backend/`, in
PowerShell, cmd or Windows Terminal, so the password prompt is hidden:

```bash
node scripts/create-user.js --email you@example.com --name "Your Name"
node scripts/create-user.js --email you@example.com --reset-password   # new password; signs out everywhere
```

It uses `MONGO_URI` from `.env`. For production, run it locally with
`MONGO_URI` pointing at the production database. It refuses to create a
second account. The password (12+ characters) is never taken as an argument;
piping it in works too (`... < password.txt`).

**Environment variables**

| Variable | Needed | Default | Meaning |
|---|---|---|---|
| `NODE_ENV` | production: `production` | – | Turns on Secure cookies, trusting Render's proxy, and the start-up checks below. |
| `CORS_ORIGINS` | production: yes | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated frontend origins allowed to call the API with cookies. |
| `SESSION_DAYS` | no | `30` | Session lifetime (sliding). |
| `COOKIE_SECURE` | no | `true` in production, else `false` | Override only if you know why; production refuses `false`. |
| `TRUST_PROXY` | no | `1` in production, else `0` | Proxies in front of the app, so rate limiting sees the real client IP. |
| `TZ` | production: `Asia/Kathmandu` (for now) | – | Stopgap for older code that reads the server's clock (`docs/timezone-locations.md`). |

In production the server **refuses to start** if `CORS_ORIGINS` is missing or
not https, or if `COOKIE_SECURE=false`. It warns at start-up when no account
exists yet.

**Local development.** Run the backend (`npm run dev`) and the frontend dev
server as before, create the account once, then sign in at
`http://localhost:5173`. The frontend calls `http://<same host>:3000/api`
with the cookie.

**Production deployment**

1. Render (backend) environment: `NODE_ENV=production`,
   `CORS_ORIGINS=https://<your-app>.vercel.app`, `TZ=Asia/Kathmandu`,
   plus the existing `MONGO_URI` and AI keys.
2. Create the account against the production database (above).
3. Vercel (frontend): `frontend/vercel.json` forwards `/api/*` to the Render
   URL, so the browser calls `/api` on the frontend's own domain and the
   login cookie stays first-party. If the Render URL changes, update it there.
4. After deploying: sign in, start and stop a task's timer, and try one
   voice message and one lead research. These go through Vercel's forwarding;
   see the limits noted in `docs/phase-1a-auth.md`.

**Postman.** Run **Auth → Log in** first (set `email` and `password` in the
environment). Postman keeps the session cookie for the other requests.


## What's real vs. a stub

Real and functional:
- Daily/weekly tasks, the timer and its records, message templates, cron
  scheduling (including the weekly review's contextual ~7-day interval).
- `services/classifierService.js` calls the real multi-provider AI router in `services/ai/` and degrade
  safely to "ask, don't guess" if every provider fails.
- Notifications are persisted (`GET /api/notifications`) for every
  reminder, review, and proactive check-in.

## Setup

```bash
cp .env.example .env      # fill in MONGO_URI + whichever AI provider keys you have
npm install
npm run dev
```

## Voice assistant

- **Speech-to-text**: `POST /api/voice/transcribe` — multipart upload,
  field name `audio` → `{ "text": "..." }`, via Groq's Whisper Large V3
  Turbo (free tier, same key pool as the rest of `services/ai/`). This
  has to go through the backend since it needs the secret Groq API key.
- **Text-to-speech**: runs entirely in the browser (see the frontend's
  `kokoro-js` integration) — no backend involvement, no separate hosting,
  no Docker. Nothing to configure here for that part.

## What's new: sessions, editing, deleting

- **Sessions**: every message/reply is tagged with a `sessionId`. Conversation
  history used for AI context (follow-up resolution) is scoped per session.
  `GET /api/sessions` lists them (aggregated from Messages: start time, last
  activity, message count, preview). `DELETE /api/sessions/:sessionId` wipes
  a session's messages + replies. System notifications (reviews, reminders)
  aren't tied to any session and show up in every session's feed.
- **Editing / deleting tasks**: `PATCH /api/tasks/:id`, `DELETE /api/tasks/:id`
  (see Tasks below).


The Postman collection in `postman/` predates daily/weekly tasks: its
Goals, Capacity and schedule requests no longer exist.

## Tasks: daily, weekly, timer and records

Everything is in `services/tasks/`: `schedule.js` holds the day rules (plain
functions), `taskService.js` every change, shared by REST and chat.

- **Two kinds.** A **daily** task has to be done on its day: `repeat` is
  `once` (one `date`), `everyday`, or `weekdays` (`days: ['monday', ...]`),
  counted from `date`. A day that passes without it being done is *missed*:
  the task stays on Today as one task with `missedDays`, and finishing it
  clears the count. A **weekly** task is free-time work: `once` (stays until
  done) or `weekly` (fresh every week; weeks start Monday).
- **CRUD**: `POST /api/tasks { title, notes, kind, repeat, days, date }`,
  `GET /api/tasks` (each task with `dueToday`, `missedDays`, `doneToday`,
  `doneThisWeek`, `postponed`, `runningSeconds`), `GET/PATCH/DELETE
  /api/tasks/:id`. Changing kind or repeat starts the schedule over from today.
- **Today**: `GET /api/tasks/today` returns the line the Today page works
  through one at a time (`queue`: the running task, then daily tasks, then
  weekly ones), what's `postponed` until a later day, what's `done` today,
  the day's numbers (`stats`), and the server's `date` and `timezone`.
  `GET /api/tasks/agenda?days=7` lists the daily tasks on each day (the
  Calendar page).
- **Timer**: `POST /api/tasks/:id/start` (stops any other running task;
  overlapping starts leave exactly one running -- the later one),
  `/stop`, `/complete`, `/postpone { until: 'later' | 'tomorrow' |
  'YYYY-MM-DD' }`, `/reopen`. Every stop -- by hand, by completing, or by
  postponing -- writes a `TimeLog`, exactly once even when requests overlap
  (a double-click, chat and the page at once); completing with no timer
  running still writes a 0-second `completed` record. Postponing a one-day task moves its
  day; anything that repeats is hidden until then and today still counts as
  missed.
- **Records**: `GET /api/time-logs?from=YYYY-MM-DD&to=YYYY-MM-DD`,
  `PATCH /api/time-logs/:id { minutes }` (a timer left running by mistake),
  `DELETE /api/time-logs/:id`. Each keeps the task's `totalSeconds` in step.
- **Chat** does the same through intents: "starting X" starts its timer,
  "done with X" completes it, "skip X" closes a one-off or leaves a repeating
  task for tomorrow as missed, "move X to Friday" postpones, "what's on today"
  lists the line. New tasks become daily when a day is named, weekly otherwise.
- **Older tasks** (goals, workspaces, recurring templates, deferral) are
  converted once at server start by `services/tasks/migrateLegacyTasks.js`;
  it only touches tasks with no `kind` and deletes nothing.

Times and days are in `DEFAULT_TIMEZONE`, never the server's. Timezone code
that still uses the server clock is listed in `docs/timezone-locations.md`.

## Tests

`npm test` runs `tests/*.test.js` with Node's built-in runner against a
throwaway database on a local MongoDB (`TEST_MONGO_URI`, default
`mongodb://127.0.0.1:27017`; database `varsha-test-<pid>`, dropped afterwards).
`MONGO_URI` is never used, and every AI call is stubbed. The server clock is
set to UTC like Render; `TEST_SERVER_TZ=Asia/Kathmandu npm test` tries another.
`TEST_VERBOSE=1` shows the app's logs.

## GTS business features

Everything below lives in `services/gts/`. The assistant researches,
drafts and plans; you review and do the outreach -- nothing is sent,
posted or published automatically, and no images/video are generated.

- **Business profile** -- `GET/PUT /api/business/profile`. The "business
  brain" (what you sell, customers, locations, brand voice, follow-up gap)
  every GTS prompt receives. Chat gets it too, plus a live snapshot of
  leads and content.
- **Leads** -- `GET/POST /api/leads` (`?status=open|new|...&q=`),
  `GET/PATCH/DELETE /api/leads/:id`, `POST /api/leads/:id/follow-up`
  (`{ date }`, default today + follow-up gap). Status changes are recorded
  in `statusHistory` for the funnel; `PATCH { logContact: true }` records a
  contact made outside a task. A likely duplicate returns 409 unless
  `force: true`.
- **Lead research (no search API)** -- `POST /api/leads/extract` with
  `{ text, sourceUrl, sport, location }` returns candidates, saves nothing.
  `text` is pasted search results / a directory page (then `sourceUrl`, the
  page it came from, is required), or just a few links, which are fetched
  (public addresses only -- private/loopback/metadata IPs are refused on
  every redirect). The AI output is checked against the source: a lead
  whose name isn't on the page is dropped, phone/email/links not on the
  page are removed, duplicates are flagged. `POST /api/leads/bulk`
  `{ leads, createTasks }` saves the reviewed ones.
- **Content** -- CRUD at `/api/content`; `POST /api/content/plan`
  `{ brief, count, platform, startDate }` saves an AI plan as
  `planned` items; `POST /api/content/:id/brief` writes one item's brief;
  `POST /api/content/:id/task` creates its production task.
**Tasks are the link.** A follow-up is a one-day daily task on its date
(`leadId`); a production task is a one-day daily task the day before the
piece goes out, or a weekly task when it has no date yet (`contentId`). A
lead's `nextFollowUpAt` only mirrors its open follow-up task; finishing that
task (REST or chat) marks the lead contacted, and finishing a production task
marks the content created (`services/gts/taskLinks.js`).

## Next implementation steps

1. Fill in whichever AI provider keys you have in `.env` — the router
   skips any provider with no keys configured.
