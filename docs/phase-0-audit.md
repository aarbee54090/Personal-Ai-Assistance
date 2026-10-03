# Phase 0 Audit — Varsha AI (barsha 2.o)

Date: 2026-09-29
Scope: `backend/`, `frontend/`, and the separate Lead app at `F:\LeaD APp\Lead app`.
Status: **audit only, no code was changed.**

Contents

1. Summary
2. Architecture map
3. Feature map (spec → existing code)
4. Dependency map
5. Duplication map
6. Risk list
7. The Lead app: what to merge and how
8. Migration plan, phase by phase
9. Decisions needed before Phase 1

---

## 1. Summary

- **The system is further along than its README says.** Chat already *acts* on most
  intents: mark done, fixed commitment (with schedule diff), recurring task, delete
  (with a code-checked "yes"), notes, finance and news. The README line "intent → action
  is a TODO" is out of date.
- **Everything the spec says to keep exists and mostly works**: priority engine,
  a deterministic one-day planner, fixed commitments, recurrence, pattern observer,
  notifications, the AI router, and GTS leads/content/products/SEO linked to tasks.
- **Missing entirely:** authentication, WeeklyFocus, WorkItem/Project, Result/Evidence,
  DecisionEngine, Customer, Order, idea lifecycle, business docs, activity history,
  goal editing, and a UI for fixed commitments.
- **Biggest risk: the live API has no login.** The production URL is in the public
  frontend JS. Anyone who finds it can read or delete your notes, money records, chats,
  tasks and leads, and use up your AI quotas.
- **Four task-flow bugs contradict the spec directly** (details in §6):
  deferred tasks never come back on their own; chat "move this to tomorrow" moves
  nothing and later pushes the task *higher*; chat "I skipped X" marks X **done**;
  yesterday's unfinished recurring tasks pile up next to today's.
- **Timezone:** the planner and the chat time parser use the *server's* timezone. That's
  correct on your PC, but probably 5h45m off on Render (UTC) unless Render sets `TZ`.
- **Lead app:** its order fields (product, qty, cost, profit, payment, delivery) are the
  GTS **Order + Customer** the spec asks for. Its login is not real security, so it
  should not be ported. Two of its UI ideas are worth porting: search with a status
  filter, and browsing by year then month.
- **No automated tests exist.** Phase 1 should start by adding a small test harness.

---

## 2. Architecture map

### Deployment

```
Browser ──► Vercel (frontend/, static)           frontend/app.js picks the API:
              index.html + app.js + gts.js         localhost → http://localhost:3000/api
              + styles.css                         anywhere else → Render URL (hardcoded)
        ──► Render (backend/, Express 4 + Mongoose 8) ──► MongoDB
              cors() open to all origins, no auth    ──► AI: Groq, OpenRouter, NVIDIA,
                                                         Cloudflare, TokenRouter
                                                     ──► RSS feeds (news)
```

`backend/` and `frontend/` are **two separate git repos**. The root folder is not a repo.

### Backend layers

```
routes/ (17 routers under /api)
  └─► controllers/ (17)
        └─► services/
              priorityEngine          score = goalWeight × impact × urgency ÷ effortMinutes
              planner/
                scheduleService       single entry point: recalculateForToday()
                dailyPlanner          gathers tasks/goals/capacity, ranks, applies pattern escalation
                schedulingEngine      pure: places ranked tasks into windows (10-min buffer)
                rescheduler           inserts a fixed commitment, re-plans, diffs
                conflictResolver      pure: diff of two block lists
              recurrenceService       templates → today's instances (idempotent by instanceDate)
              patternObserver         writes Pattern records; dailyPlanner reads them
              classifierService       chat intent + reply (AI)
              aiEstimationService     impact + effortMinutes for new tasks (AI)
              timeExtractor           start/end of a fixed commitment (AI)
              notificationService     writes Notification
              financeService          month summary
              gts/                    taskLinks, snapshot, leadResearch, contentPlanner,
                                      seoService, businessContext, sanitize, ai
              news/                   collector → dedupe → rule filter → AI rating →
                                      summarize → images → digest (14 files)
              ai/                     aiRouter → keyManager → providerAdapters (5 providers)
                    └─► models/ (18)

jobs/ (node-cron, started from server.js)
  evening review   20:00 server time       reminders       hourly, 24h a day
  weekly review    18:00 server time*      recurring tasks 00:01 server time (+ once at boot)
  news pipeline    every 4h, Asia/Kathmandu; digest 08:00 Asia/Kathmandu
  * "last run" is kept in memory, so it resets on every restart
```

### Data relationships

```
Goal 1──* Task *──1 Lead
            │  *──1 ContentItem *──1 Product 1──* ProductImage (bytes in Mongo)
            │  *──1 Product
            └─ recurrenceTemplateId ──► Task (status 'template')

Schedule   one per date: blocks[].taskId, unscheduled[].taskId, availableWindows
Capacity   one per date: hours
Pattern    ──► taskId | goalId
Message    sessionId (client-generated UUID)
Notification  sessionId | null ──► taskId / goalId
Standalone: Note, Transaction, BusinessProfile (key 'gts'), UserNewsPreference (key 'default')
News: NewsArticle ──► NewsRun, NewsSource
```

### Design rules already in the code (keep them)

- **A workspace is a view filter, not a scheduling boundary.** Personal and GTS share one
  schedule and one capacity (`utils/workspace.js`). This is exactly spec §4.
- **The Task is the source of truth for "what's next" on a GTS record.** A lead's
  `nextFollowUpAt` only mirrors its pending follow-up task (`gts/taskLinks.js`).
  Finishing that task marks the lead contacted; finishing a content task marks it created.
- **AI output is never trusted.** It is cleaned like form input (`gts/sanitize.js`).
  Lead research drops any name, phone or link that isn't on the source page. SEO is
  draft-only, and "approved" is set only by you. News headlines come from real records only.
- **Status changes only go through `PATCH /tasks/:id/status`**, so their side effects
  (pattern observer, lead/content updates, re-plan) can't be skipped.
- **Destructive chat actions need a code-checked "yes"**, not a second AI call.

---

## 3. Feature map (spec → existing code)

| Spec area | Exists? | Where | Gap for the spec |
|---|---|---|---|
| Tasks | Yes | `models/Task.js`, `taskController` | Status set is `pending/done/skipped/deferred/template`; no `started/paused/blocked`; no `deferReason`, `result`, `workItemId`. `scheduledFor` exists but nothing uses it. |
| Goals | Partly | `models/Goal.js`, `goalController` | Create, list and delete work. **No edit** for title or definition (only weight/status endpoints, and the UI can't edit at all). |
| Weekly Focus | No | — | New. |
| WorkItem / Project | No | — | New. |
| Result / Evidence | No | Nearest: `ContentItem.performance`, `Lead.statusHistory` | New. |
| Decision engine | No | Pieces: `priorityEngine.getTopTask` (4 callers), `dailyPlanner` escalation | New service; becomes the one "what next" source. |
| Priority engine | Yes | `services/priorityEngine.js` | Keep as one input. |
| Scheduler | Yes, today only | `services/planner/*` | One window starting at `WORKDAY_START_HOUR`; ignores the current time; no Tomorrow/Week (the Calendar tabs say "not available yet"). |
| Fixed commitments | Yes | chat intent, `POST /schedule/today/fixed-commitment` | **No UI form.** Only affects the day it falls on; no calendar to see future ones. |
| Capacity | Yes | `models/Capacity.js` | Must be set **every day**; if not set, nothing is scheduled. Uses 100% of the hours given. |
| Recurrence | Yes | `recurrenceService`, `recurringTaskJob` | Old unfinished instances are never closed, so they pile up. |
| Patterns | Partly | `patternObserver` | `interruption` is never recorded (function unused); `contradiction` is never written. A reschedule pattern **doubles** the task's score, which is the "raise priority forever" behavior spec §11 rejects. |
| Notifications / reviews | Yes | `notificationService`, `reviewController`, jobs | Evening review only counts done/pending. Morning brief exists but is never sent. |
| Notes / Quick capture | Notes yes | `noteController`, chat `note` intent | No always-available capture box. No idea vs note distinction. |
| Ideas lifecycle | No | — | New (proposed as a kind of Note, see Phase 3). |
| Documentation / SOPs | No | — | New (proposed as a kind of Note). |
| Chat | Yes | `messageController`, `classifierService` | Mostly wired (README is stale). Wrong or missing actions are listed in §6. No GTS actions (lead/order updates) by chat. |
| Voice | Yes | `voiceController` (Groq STT), browser TTS | Keep. |
| Finance | Yes (personal) | `Transaction`, `financeController` | No workspace (personal and GTS money are mixed), no link to orders, no outstanding payments. |
| Intelligence / news | Yes, elaborate | `services/news/*` | Keep. It must stay off Today. The feed is global (single-user). |
| GTS dashboard | Yes | `dashboardController`, `gts/snapshot.js` | Keep; add orders/customers. |
| Leads | Yes, rich | `leadController`, `gts/leadResearch.js` | Keep. Add "won → customer". |
| Customers | No | Lead app has them inside its lead rows | New. |
| Orders | No | Lead app has them inside its lead rows | New. |
| Content | Yes | `contentController`, `gts/contentPlanner.js` | Keep. Batching is missing (needs WorkItem). |
| Products + SEO | Yes | `productController`, `gts/seoService.js` | Keep; the per-product "missing" list already gives specific SEO actions. |
| Website / CMS | Category only | task `category: 'website'` | No records. Use WorkItems in the GTS workspace for now. |
| Business profile | Yes | `BusinessProfile`, `businessController` | Keep. |
| Authentication | **No** | — | New (Phase 1). |
| Activity history | No | Only `Lead.statusHistory` and chat messages | New. |
| Progress | Partly | dashboard: done today/week, goal progress | Needs business indicators (orders, revenue) once Orders exist. |

---

## 4. Dependency map

### Who calls what

| Service | Called by |
|---|---|
| `scheduleService.recalculateForToday` | taskController (create recurring, status, edit, delete), leadController, contentController, productController, messageController, rescheduler, scheduleController |
| `dailyPlanner.planToday` | scheduleService → uses priorityEngine, patternObserver, schedulingEngine |
| `priorityEngine.getTopTask / rankTasks` | taskController (`/top`, `/ranked`), messageController (chat context), reminderCheckJob, dashboardController, dailyPlanner |
| `gts/taskLinks` | taskController, messageController, leadController, contentController, productController |
| `gts/snapshot.buildGtsSnapshot` | dashboardController, messageController |
| `ai/aiRouter.route` | classifierService, aiEstimationService, timeExtractor, gts/ai, news pipeline; transcription shares its keys |
| `patternObserver` | taskController, messageController, dailyPlanner, reviewController, dashboardController |

### Packages

- Backend: express 4, mongoose 8, cors, body-parser, dotenv, multer, node-cron, rss-parser. Dev: nodemon.
- Frontend: express + dotenv (only for the local static server). No build step.
- **No test framework, no auth libraries, no rate limiter.**

### Frontend → API

- About 40 raw `fetch()` calls in `app.js`/`gts.js`, plus three different helpers
  (`apiSend`, `apiGet`, `gtsApi`). Adding auth means routing all of them through one
  helper.
- Product photos load through `<img src=".../api/products/:id/images/:imageId">`. Those
  requests can't carry an `Authorization` header, which affects the auth design (§8, Phase 1).

---

## 5. Duplication map

| What | Where | Fix (phase) |
|---|---|---|
| `todayDateString()` defined 5 times | `utils/today.js`, `scheduleController`, `recurrenceService`, `dailyPlanner`, `rescheduler` | Use `utils/today.js` everywhere (5) |
| "Is this today?" / "start of today" in **server** time, while the rest uses `DEFAULT_TIMEZONE` | `dailyPlanner.isToday`, `rescheduler.isToday`, `schedulingEngine.isHardDeadline`; `startOfToday()` in messageController, reviewController, reminderCheckJob | One timezone helper (5) |
| "What should I do now" computed 4 ways | `/tasks/top`, reminder job, chat context, dashboard ranking | Decision engine (5) |
| `escapeRegex` | leadController, noteController, messageController | Move to a util (10) |
| AI JSON parsing: strict vs tolerant | classifier, estimator and timeExtractor use `JSON.parse`; news/GTS use the tolerant `extractJson` | Use `extractJson` everywhere (7) |
| Goal progress computed twice | dashboardController, reviewController | Shared helper (7) |
| Frontend API helpers | `apiSend`, `apiGet`, `gtsApi`, ~40 raw `fetch` | One `api()` helper (1a) |
| Two "Lead" concepts | Barsha `Lead` (B2B outreach pipeline) vs Lead app `Lead` (really a customer + order row) | Don't add a second Lead model; map Lead app rows into Customer + Order (6) |
| Follow-up date | Barsha: follow-up **Task** is the source of truth; Lead app: plain `followUpDate` field | Keep Barsha's approach (6) |

---

## 6. Risk list

Ordered by severity. "Verified" means I confirmed it in the code. "Verify" means it
depends on deployment settings I can't see.

| # | Sev. | Problem | Evidence | Fix in |
|---|---|---|---|---|
| 1 | **Critical** | **No authentication on a public API.** `cors()` allows every origin, and the Render URL is in public frontend JS. Anyone can read or delete notes, money records, chats, tasks and leads, and run up AI usage (chat, lead research, SEO, voice). | Verified: `app.js` has no auth middleware; `frontend/app.js:5` | 1a |
| 2 | High | **Deferred tasks never come back on their own.** The planner and every view only read `pending`; nothing moves `deferred` back. | Verified: grep shows no code that reverts `deferred` | 0.5 or 7 |
| 3 | High | **Chat "move this to tomorrow" doesn't move it.** It only adds 1 to `rescheduleCount`; the task stays pending *today*. After 2–4 reschedules, dailyPlanner **doubles** its score. | Verified: `messageController.js:459-473`, `dailyPlanner.js:18` | 0.5 or 7 |
| 4 | High | **Chat "I skipped X" or "I'm doing X" marks X done.** The classifier puts done, skipped and in-progress all under `status_update`, and the controller always sets `done`. | Verified: `classifierService.js:59`, `messageController.js:443` | 0.5 or 7 |
| 5 | High | **Recurring instances pile up.** Yesterday's unfinished "Check leads" stays pending next to today's. | Verified: `recurrenceService.js` never closes old instances | 0.5 or 7 |
| 6 | High (verify) | **Planner times use the server's timezone.** Windows are built with `setHours(WORKDAY_START_HOUR)` in server-local time, and timeExtractor's "15:00" is also parsed in server-local time. On a UTC server, "9:00" becomes 14:45 Nepal time and a 3pm meeting becomes 8:45pm. | Verified in code; depends on Render's `TZ` (not set in the local `.env`) | 0.5 or 5 |
| 7 | Medium | Re-planning at 3pm puts blocks from 9am, in the past. | Verified: `dailyPlanner.buildAvailableWindows` | 5 |
| 8 | Medium | Past fixed commitments stay `pending` forever, cluttering pending lists, chat context and "delete all". | Verified | 7 |
| 9 | Medium | Chat `new_thought` creates a **task** from every captured idea. `interruption` creates a task due in 24h, which gets urgency ×3 and jumps to the top. Both contradict spec §12–13. | Verified: `messageController.js:475-501` | 7 |
| 10 | Medium | No capacity set means nothing is scheduled; capacity has no default and no buffer. | Verified | 5 |
| 11 | Medium | Invalid values can be saved: `updateTask`, `updateWeight` and `setStatus` use `findByIdAndUpdate` **without `runValidators`**. For example, weight "Huge" gives NaN scores. | Verified | 1a (validation) |
| 12 | Medium | Query-parameter operator injection: `?status[$ne]=x` or `?sessionId[$ne]=` becomes a Mongo operator (Express's default query parser). Harmless for one user, but it matters once there are accounts. | Verified pattern (`taskController.listAll`, `messageController.listMessages`) | 1b |
| 13 | Medium | Cron problems: the evening review runs at 20:00 **server** time; reminders fire through the night; the weekly review's "last run" resets on restart; job errors are **silently swallowed** (node-cron emits `task-failed` and nothing listens). | Verified: `jobs/*`, `node_modules/node-cron/src/task.js:25` | 7 |
| 14 | Low | 500 errors return the raw `err.message` to the client. | `middleware/errorHandler.js` | 10 |
| 15 | Low | Lead-research SSRF guard checks DNS, then `fetch` resolves again (DNS-rebinding gap); IPv6 private ranges are only partly covered. Acceptable once only you can call it. | `gts/leadResearch.js:71-84` | 10 |
| 16 | Low | Classifier logs the full AI reply (your personal context) to server logs. | `classifierService.js:224` | 10 |
| 17 | Low | Stale docs: backend README says messageController is a TODO (it mostly isn't) and refers to `.env.example` (it doesn't exist). | Verified | 10 |
| 18 | Data (verify) | **Both apps use a Mongo collection named `leads`** with different shapes. If both `.env` files point at the *same database*, they are writing into one collection. Check this before any import. | Both define `mongoose.model('Lead')` | before 6 |
| 19 | Secrets (verify) | `backend/.env` holds 6 values (Mongo URI, AI keys). `.gitignore` covers it, and `.vercelignore` excludes the frontend `.env`. I couldn't run git in this session, so run `git -C backend log --all --oneline -- .env` and confirm it prints nothing. | — | now |

---

## 7. The Lead app: what to merge and how

The Lead app (`F:\LeaD APp\Lead app`) is a separate React/Vite + Express (ESM) app on port 3636.

| Lead app piece | Verdict | Where it goes in Barsha |
|---|---|---|
| Login (`authController.js`: compares plain env username/password; the frontend stores `leadapp_loggedIn=true` in localStorage; **the `/api/leads` routes are unprotected**) | **Don't port.** It isn't security. | Replaced by real auth (Phase 1). |
| `customerName`, `contactNo`, `address`, `repeatCustomer` | Port as a concept | **Customer** model (Phase 6). "Repeat customer" is *computed* from order count, not typed in. |
| `product`, `qty`, `value`, `cost`, `profit`, `payment`, `orderStatus`, `deliveryDate` | Port as a concept | **Order** model (Phase 6). Profit is **computed** (value − cost), not typed in, per spec §48. |
| `status` new/contacted/converted/lost | Map | Barsha Lead statuses; `converted` → `won` + Customer. |
| `followUpDate` | Map | Barsha's follow-up **Task** (the existing `taskLinks.scheduleFollowUp`). |
| Table view + search + status filter | Port the idea | Orders page (vanilla JS, matching `gts.js`). Barsha's Leads page already has search. |
| "Browse by date": year → month → table | Port the idea | A "group by month" view on the Orders page. |
| React components | Don't port | Barsha's frontend is vanilla JS with no build step; rewriting the frontend is out of scope. |
| Existing Lead app data | Your call (§9) | One-off script `scripts/import-lead-app.js --dry-run` → Customer + Order (+ Lead for rows with no order), de-duplicated by phone using the existing `findDuplicate` logic. |

---

## 8. Migration plan, phase by phase

Rules for every phase:

- **Additive first.** New fields default to `null` or empty. Missing fields keep today's
  meaning, using the same trick `workspaceFilter` already uses (`$in: [value, null]`).
- **No endpoint is removed.** New behavior lives on new endpoints or optional parameters.
- **Data migrations are scripts** in `backend/scripts/` with `--dry-run`, following the
  existing `migrate-effort-to-minutes.js`.
- **Every phase ends with passing tests and an updated Postman collection.**

### Phase 0.5 (optional, recommended): stop-the-bleeding fixes

Small fixes for risks 2–6 so current usage stops producing bad data while the bigger
phases are built.

| | |
|---|---|
| Change | (a) Chat `status_update` honors skipped and in progress (the classifier returns a `taskStatus`). (b) Chat `reschedule` actually defers to a date (default: tomorrow). (c) Deferred tasks come back as `pending` on their date, via a new optional `deferUntil`. (d) The midnight job marks earlier days' untouched recurring instances `skipped`. (e) The planner and time parser use `DEFAULT_TIMEZONE`, not server time. |
| Files | `messageController.js`, `classifierService.js`, `taskController.js`, `models/Task.js` (+`deferUntil`), `recurrenceService.js`, `dailyPlanner.js`, `schedulingEngine.js`, `rescheduler.js`, `timeExtractor.js`, `utils/today.js` |
| APIs | `PATCH /tasks/:id/status` accepts optional `deferUntil`. Nothing else changes. |
| Compat | Existing deferred tasks have no `deferUntil` and stay hidden as today until you decide (§9). |
| Tests | Each bug gets a regression test (this needs the Phase 1a harness, so the harness comes first). |

### Phase 1a: login gate (urgent, small)

| | |
|---|---|
| Exists | Nothing. The API is public. |
| Change | `User` model (email, bcrypt password hash, name, timezone). `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`. **No public signup**: your account is created with `node scripts/create-user.js`. A `requireAuth` middleware on every `/api` route except auth and `/health`. Session = signed JWT in an **httpOnly, Secure, SameSite=Lax cookie**. CORS restricted to your frontend origin, with credentials. Rate limit on login and the AI-heavy routes. `runValidators` on the update endpoints (risk 11). Test harness: `node --test` + the app on a random port + built-in `fetch`, against a separate test database (no new test packages). |
| Why | Risk 1. It is live now. |
| If not | Your notes, finances and chats stay readable and deletable by anyone with the URL. |
| Cookie detail | The frontend (vercel.app) and backend (onrender.com) are different sites, and browsers increasingly block cross-site cookies. Fix: a **Vercel rewrite** `/api/* → Render`, so the browser only sees one site. Locally, `localhost:5173` and `localhost:3000` count as the same site, so local development keeps working. The same cookie also makes product `<img>` URLs work. |
| Files | New: `models/User.js`, `middleware/auth.js`, `controllers/authController.js`, `routes/authRoutes.js`, `scripts/create-user.js`, `test/*`. Changed: `app.js`, `package.json` (bcryptjs, jsonwebtoken, cookie-parser, express-rate-limit), `frontend/app.js` (one `api()` helper replacing ~40 `fetch` calls, a 401 → login screen), `frontend/gts.js`, `frontend/index.html` (login form), `frontend/vercel.json` (rewrite). |
| Models | +User. |
| APIs | +3 auth endpoints. Every other endpoint now needs the cookie (401 without it). Shapes are unchanged. |
| Screens | New login screen. The rest is unchanged. |
| Compat | Same data, same responses. Env: `JWT_SECRET`, `FRONTEND_ORIGIN`. |
| Tests | Login ok/bad password/rate limit; each router returns 401 without a cookie; logout; the existing CRUD smoke tests still pass when logged in. |

### Phase 1b: data ownership

| | |
|---|---|
| Change | `ownerId` on every user-owned model: Task, Goal, Note, Capacity, Schedule, Pattern, Message, Notification, Transaction, Lead, ContentItem, Product, ProductImage, BusinessProfile, UserNewsPreference (and every new model from birth). Every query is scoped by `ownerId`. Services take `ownerId` (planner, recurrence, patterns, taskLinks, snapshot, businessContext, finance). Jobs loop over users. The chat pending-delete map is keyed by user + session. `mongoose.set('sanitizeFilter', true)` fixes risk 12. |
| Why | Spec §35–36. |
| Size | This touches **~35 backend files**, mostly mechanically. That's why it's split from 1a. |
| Migration | `scripts/migrate-assign-owner.js --dry-run` assigns every existing document to your user. Unique indexes change from `date` → `(ownerId, date)` on Capacity/Schedule, and from `key` → `(ownerId, key)` on BusinessProfile/UserNewsPreference. The script drops and rebuilds them. |
| Not owned (for now) | NewsSource, NewsArticle, NewsRun: one shared feed. Fine for one user; noted as a limit. |
| Compat | Deploy, run the script, done. Nothing is deleted; unassigned records are just invisible until the script runs. |
| Tests | Two users: user B can't read, update or delete user A's records on any router; the planner only schedules the owner's tasks. |

### Phase 2: Weekly Focus

| | |
|---|---|
| Exists | Nothing. Closest: task `category`. |
| Change | `WeeklyFocus { ownerId, day 0–6, subject, workspace, categories[] (optional link to task categories), order }`. No targets here; targets live on WorkItems (Phase 3), per spec §8. |
| Why / if not | Spec §7. Without it the decision engine has no "which area today" signal. |
| Files | New model, controller and routes; `app.js` mount; frontend Settings editor + Today header line. |
| APIs | +`GET/POST /api/weekly-focus`, `PATCH/DELETE /api/weekly-focus/:id`, `GET /api/weekly-focus/today`. |
| Screens | Settings → "Weekly focus" (7 rows). Today shows "Sunday · Content". |
| Compat | Purely additive. No focus = today's behavior. |
| Tests | CRUD; "today" uses the Nepal weekday, not the server's; empty state. |

### Phase 3: WorkItem / Project + Quick Capture, Ideas and Docs

| | |
|---|---|
| Change | `WorkItem { ownerId, title, workspace, goalId?, weeklyFocusId?, status active/paused/done/dropped, target? {quantity, unit}, dueDate?, notes, links (leadId/orderId/productId) }`. `Task.workItemId` (optional). `ContentItem.workItemId` (optional), so a content batch counts real output. **Notes gain `kind: note / idea / doc`** (default `note`), plus for ideas `ideaStatus: inbox / kept / scheduled / converted / dropped`. Convert idea → WorkItem or Task, keeping a back-link. `POST /api/capture`: saves a Note of kind `idea` instantly. It never creates a task and never changes the current task. |
| Why | Spec §9, §12–13, §26, §30–31. Reusing Note for ideas and docs avoids two new models and keeps Notes simple. |
| If not | Content batching becomes 7–14 task cards; ideas become tasks. |
| Files | New WorkItem model, controller and routes; `models/Note.js`, `noteController.js`, `models/Task.js`, `models/ContentItem.js`, `taskController.js`; frontend Projects page, Notes filter tabs (Notes / Ideas / Docs), capture box. |
| APIs | +`/api/work-items` CRUD, +`POST /api/capture`, +`POST /api/notes/:id/convert`. `GET /api/notes` gains optional `?kind=`, and its default response is unchanged. |
| Compat | Existing notes have no `kind`, which is read as `note`. Standalone tasks are unaffected. |
| Tests | WorkItem CRUD; a batch's progress counts linked content; capture never creates a Task; idea conversion; old notes still list. |

### Phase 4: Result / Evidence + activity history

| | |
|---|---|
| Change | `Result { ownerId, taskId?, workItemId?, expected, actual, observations, metrics[{label,value,unit}], conclusion, nextRecommendation, completedAt }`. Optional: `PATCH /tasks/:id/status {status:'done', result}` and `POST /api/work-items/:id/result`. `Activity { ownerId, at, type, refs, summary }` is an append-only log written by services (task done/deferred, lead status, order stage, work started early). |
| Why | Spec §19–20, §42, and "unified activity/history". The daily review and pattern observer need facts, not guesses. |
| Compat | Simple tasks stay TASK → DONE; a result is never required. |
| Tests | Done without a result works as today; with a result it is stored and linked; activity entries are written for each event type. |

### Phase 5: Decision engine

| | |
|---|---|
| Exists | `getTopTask` = highest score that fits capacity. No context. |
| Change | `services/decisionEngine.js` → `decideNext(ownerId, now)` returns **one** `now` + **one** `next` + `today {plannedMin, flexibleMin}` + `focus`, each with a plain-words `why`. Deterministic rules, in order: (1) a `started` task stays NOW; the engine never switches it automatically; (2) a fixed commitment starting soon limits the choice to work that fits before it; (3) candidates are actionable pending tasks plus **virtual GTS suggestions** (follow-up due, order needing action, unpaid order, content due this week, the lowest-SEO product), which are not saved until you accept one; (4) the base score from priorityEngine, adjusted for the weekly-focus match and deadline; (5) a task postponed repeatedly is **not boosted**; it comes back with "needs a decision" so the UI asks why. AI only rewords `why` if you want; it never chooses. Also: the one timezone helper, windows start at the later of `now` and the workday start, and a default weekly capacity with a buffer (e.g. 75% of the hours). |
| Why | Spec §14–16. It replaces the four "what next" copies. |
| APIs | +`GET /api/decision/now`, +`POST /api/tasks/:id/start`. `GET /tasks/top` keeps the same shape but is backed by the engine. |
| Compat | `/tasks/top`, `/tasks/ranked` and the reminder job keep working. |
| Tests | No tasks; started task stays; meeting in 30 min → only fitting work; postponed 3× → needs a decision, not a higher score; focus changes the pick; a GTS suggestion becomes a task only when accepted. |

### Phase 6: GTS records ↔ planner (Customers, Orders, Lead app merge)

| | |
|---|---|
| Change | `Customer { ownerId, name, contactPerson, phone, email, address, location, leadId?, notes }`. `Order { ownerId, customerId, leadId?, items[{productId?, description, qty, unitPrice, unitCost}], stage received / payment / design_approval / production / quality_check / delivery / completed / cancelled, stageHistory[], payment {status pending/partial/paid, amountPaid}, orderDate, dueDate, deliveredAt, notes }`. Value, cost and profit are **computed**. Lead `won` → "Convert to customer" (creates or links a Customer; never creates orders by itself). `taskLinks.createOrderTask(order, stage)`: completing that task advances **only its own stage**. `Transaction.workspace` (default personal) + optional `orderId`, so outstanding payments come from orders. Lead app import script (§7). |
| Why | Spec §23–24, §29, §22; this is the Lead app merge. |
| APIs | +`/api/customers`, +`/api/orders` CRUD, +`POST /api/leads/:id/convert`, +`POST /api/orders/:id/task`. The dashboard `?workspace=gts` gains `orders` and `customers` sections. Existing fields are unchanged. |
| Screens | GTS → Orders (table + search + stage filter + group-by-month), Customers (list with their orders). |
| Compat | Existing leads untouched. Old transactions have no workspace, which reads as personal. |
| Tests | Order CRUD; computed profit; stage task completes the stage; won → customer; import dry-run on a copy of Lead app data; an order task and a personal task compete for the same capacity. |

### Phase 7: Task lifecycle + pattern observer + chat + daily review

| | |
|---|---|
| Change | Task statuses + `started, paused, blocked`; fields `startedAt, completedAt, deferUntil, deferReason (too_large / unclear / blocked / low_importance / wrong_timing / interrupted / no_time / changed_direction / other), deferHistory[], blockedReason, resultId`. Past fixed commitments drop out of pending views and the planner, and the daily review asks once "did it happen?" (**never auto-marked done**). Remove the ×2 reschedule escalation; replace it with a "why?" prompt that offers break down / move / pause / drop / clarify / change target. Record interruptions (capture while a task is started). Add an estimate-drift pattern (`startedAt` → `completedAt` vs `effortMinutes`). Chat: `new_thought` → capture (idea), not a task; `interruption` → capture, or an urgent task only if you say so; add started / paused / blocked, "work ahead", and lead/order status by chat. Daily review: DONE / MOVED / RESULTS / OPEN / TOMORROW's first action, built from the activity log. Cron jobs get the timezone option and error logging; the weekly review's last run is stored in the DB. |
| Compat | Old `deferred` tasks with no `deferUntil`: see §9. Old statuses are unchanged. |
| Tests | The spec's edge cases: completed early, unfinished 3/7, postponed repeatedly, idea during a task, meeting inserted, work ahead, target changed/removed, task deleted, work item completed. |

### Phase 8: Today screen

| | |
|---|---|
| Change | Replace the 4 summary cards and the full timeline with **NOW** (title, why, time left, Start / Done / Not now → defer with reason, pause, skip, drop), **NEXT** (one line), **TODAY** (planned vs flexible), and an always-visible **+ Capture**. The full timeline moves to Calendar → Today. |
| Mobile | Bottom bar: Today · Capture · Tasks · GTS · More. NOW and Capture fit without scrolling. |
| Compat | Nothing removed from the backend; the timeline still exists on Calendar. |

### Phase 9: Navigation

| | |
|---|---|
| Change | Grouped nav: **Home** (Today) · **Work** (Tasks, Calendar, Projects) · **GTS** (Business, Leads, Orders, Content, Products, SEO) · **Knowledge** (Notes, Ideas, Intelligence) · **Insights** (Progress, Finance) · Settings. Chat becomes a drawer, reachable from anywhere. The GTS group is always visible; the workspace switch becomes a filter on Tasks/Projects/Goals. |
| Compat | Existing `#page` URLs keep working through aliases. |

### Phase 10: Testing, security, cleanup

Full edge-case pass (spec §58); remove the duplicates in §5; generic 500 messages;
SSRF pinning (connect to the checked IP); stop logging personal content; update both READMEs
and the Postman collection; review secrets.

---

## 9. Decisions needed before Phase 1

1. **Phase 0.5 now, or strictly in spec order?** I recommend doing it right after the
   1a test harness. Bugs 2–5 are corrupting your task data today.
2. **Split Phase 1 into 1a (login gate) and 1b (ownerId everywhere)?** I recommend it.
   1a closes the public-data hole within a small change; 1b is large and mechanical.
3. **Accounts: only you, created by a script (no signup page)?** I recommend it. Adding
   signup later is easy.
4. **OK to add a Vercel rewrite so the API is reached through the frontend's domain?**
   Secure cookie login across vercel.app ↔ onrender.com needs it (§8, Phase 1a).
5. **Lead app data: import it or start Orders fresh?** If importing: is it real data,
   and does it use the **same MongoDB database** as Barsha (risk 18)?
6. **Your existing `deferred` tasks** are currently invisible. When Phase 0.5/7 lands,
   should they come back as pending today, or should I list them first so you choose?
