# Personal AI Assistant — Backend (MVC, REST API)

Node.js/Express + MongoDB backend implementing the design in
`personal-ai-assistant-design.md`: goals/tasks data model, priority
engine, message classifier (with real conversational replies), pattern
observer, notifications, and scheduled daily/weekly reviews. Pure REST
API with CORS enabled — pairs with the separate
`personal-ai-assistant-frontend` project, which runs on its own port.

## Structure (MVC)

```
config/          Environment + DB connection setup
models/          Goal, Task, Pattern, Message, Notification, Capacity
controllers/     Request handlers, one per resource + the message pipeline
services/        Classifier, priority engine, pattern observer,
                 notifications, AI estimation, and services/ai/
                 (the multi-provider AI router)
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

CORS is already enabled (`cors()` in `app.js`) so the frontend can call
this backend from a different origin/port without extra configuration.


## What's real vs. a stub

Real and functional:
- Data model, priority engine scoring formula + capacity filtering,
  message templates, reschedule/stale-goal detection, cron scheduling
  (including the weekly review's contextual ~7-day interval), and the
  governance rule (weight/status changes only via explicit endpoints).
- `services/classifierService.js` and `services/aiEstimationService.js`
  call the real multi-provider AI router in `services/ai/` and degrade
  safely to "ask, don't guess" if every provider fails.
- Notifications are persisted (`GET /api/notifications`) for every
  reminder, review, and proactive check-in.

Still a TODO:
- `messageController.js`'s intent → action wiring (a status-update
  message should actually mark the matching task done, an interruption
  should actually trigger re-ranking, etc.). Right now the classifier
  correctly identifies intent and logs it, but the follow-through action
  is only stubbed with TODOs.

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
- **Editing**: `PATCH /api/tasks/:id` reassigns a task's goal (or unlinks it
  by passing `goalId: null`) or renames it.
- **Deleting**: `DELETE /api/tasks/:id` and `DELETE /api/goals/:id`. Deleting
  a goal un-links its tasks (they become standalone) rather than deleting
  them too.


1. Import `postman/Personal-AI-Assistant.postman_collection.json` and
   `postman/Personal-AI-Assistant.postman_environment.json`, select the
   "Personal AI Assistant — Local" environment.
2. Suggested order:
   - **Health check** — confirms server + DB are up.
   - **Goals → Create goal** — saves the id into `{{goalId}}` automatically.
   - **Tasks → Create task (linked to goal)** — saves into `{{taskId}}`;
     also where the real AI estimation call happens — check your terminal
     for which provider answered.
   - **Tasks → Create standalone task (no goal)** — exercises the
     "tasks don't require a goal" rule.
   - **Capacity → Set today's capacity** — e.g. `{"hours": 3}`.
   - **Tasks → Get today's top task** — should return the highest-scoring
     task that fits your capacity.
   - **Messages → Send message — ...** — each one runs through the real
     classifier; check `status` (`processed` vs `clarification_requested`)
     and `intent` in the response.
   - **Reviews → Trigger evening/weekly review** — then check
     **Notifications → List notifications** to see what got created.
3. **Notifications → Mark one read / Mark all read** — exercises the
   read/unread state.

## Workspaces (Personal / GTS)

- Every task and goal has `workspace: "personal" | "gts"` (default
  `personal`). Records from before this field existed have no value stored
  and are treated as personal everywhere -- no migration needed.
- List endpoints take an optional `?workspace=` filter: `GET /api/tasks`,
  `/api/tasks/pending`, `/api/tasks/top`, `/api/tasks/ranked`,
  `/api/goals`. Omit it to get every workspace, as before.
- `POST /api/tasks` / `POST /api/goals` accept `workspace`; a task linked to
  a goal defaults to that goal's workspace. `PATCH /api/tasks/:id` can move
  a task between workspaces.
- `POST /api/messages` takes `{ text, sessionId, workspace }`. The chat's
  goals/tasks context, anything it creates, and "delete all my tasks" are
  all limited to that workspace.
- The planner is deliberately **not** workspace-aware: both workspaces share
  one day's capacity and one schedule. Schedule blocks carry `workspace`
  only so the UI can label them.
- `GET /api/dashboard?workspace=gts` backs the GTS Dashboard page in one
  call: today's schedule narrowed to that workspace (plus the whole day's
  `plannedMinutes`), pending tasks ranked by the priority engine (fixed
  commitments excluded), tasks completed today / this week, and active
  goals with progress and a `stale` flag (no activity for 21+ days).
  Read-only -- it never re-plans the day. For GTS it also returns `sales`
  (status counts, follow-ups due, pipeline value, won this month, funnel),
  `content` (pipeline, ready for creation, going out this week) and `seo`
  (average completeness, incomplete products).

## GTS business features

Everything below lives in `services/gts/`. The assistant researches,
drafts and plans; you review and do the outreach -- nothing is sent,
posted or published automatically, and no images/video are generated.

- **Business profile** -- `GET/PUT /api/business/profile`. The "business
  brain" (products overview, customers, locations, brand voice, follow-up
  gap) every GTS prompt receives. Chat in the GTS workspace also gets it,
  plus a live snapshot of leads/content/SEO.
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
  `{ brief, productIds, count, platform, startDate }` saves an AI plan as
  `planned` items; `POST /api/content/:id/brief` writes one item's brief;
  `POST /api/content/:id/task` creates its production task.
- **Products + SEO** -- CRUD at `/api/products`; photos via
  `POST /api/products/:id/images` (multipart `image`, max 5 MB, stored in
  MongoDB because Render's disk is ephemeral; or JSON `{ url }`), served
  from `GET /api/products/:id/images/:imageId`. `POST /api/products/:id/seo`
  writes an SEO *draft* (vision describes the real photos when available);
  every product response carries `seoCompleteness { score, missing }`.
  `POST /api/products/:id/task` creates an SEO task.

**Tasks are the link to the planner.** Tasks gain `category`
(general/sales/content/seo/website/admin) and optional
`leadId`/`contentId`/`productId`. Follow-ups, production and SEO tasks go
through the normal priority engine and schedule. A lead's `nextFollowUpAt`
only mirrors its pending follow-up task; finishing that task (REST or
chat) marks the lead contacted, and finishing a production task marks the
content created (`services/gts/taskLinks.js`).

## Next implementation steps

1. Fill in the TODOs in `messageController.js` so each classified intent
   actually acts (mark a task done, re-rank on interruption, capture a
   new goal/task, defer on reschedule) instead of just logging.
2. Fill in whichever AI provider keys you have in `.env` — the router
   skips any provider with no keys configured.
