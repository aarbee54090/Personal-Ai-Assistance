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

## Next implementation steps

1. Fill in the TODOs in `messageController.js` so each classified intent
   actually acts (mark a task done, re-rank on interruption, capture a
   new goal/task, defer on reschedule) instead of just logging.
2. Fill in whichever AI provider keys you have in `.env` — the router
   skips any provider with no keys configured.
