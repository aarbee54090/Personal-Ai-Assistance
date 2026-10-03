# Phase 1A: authentication

Date: 2026-09-29. Scope: a login boundary around the existing API. No ownership
(`ownerId`) yet; that's Phase 1B.

## 1. Implementation map (state before Phase 1A)

| # | Area | What exists |
|---|---|---|
| 1 | Server entry | `server.js`: `dotenv` → `connectDB()` → `initScheduler()` (cron jobs) → `app.listen(PORT)`. `app.js` builds the Express app (exported, so tests can start it without jobs). |
| 2 | Route structure | `app.js` mounts 17 routers under `/api/*`, plus `GET /health`; then `errorHandler`. No middleware between `bodyParser.json({limit:'1mb'})` and the routers. |
| 3 | API routes | ~85 endpoints: goals, tasks (incl. `/move` from 0.5), messages, reviews, notifications, capacity, sessions (chat sessions), voice (multipart upload), schedule, notes, finance, news, dashboard, leads, content, products (incl. multipart image upload and `GET /:id/images/:imageId` used by `<img>` tags), business. **All public.** |
| 4 | Frontend API calls | `frontend/app.js` picks `http://localhost:3000/api` on localhost, else the Render URL (hardcoded). ~38 raw `fetch()` calls plus 3 helpers (`apiSend`, `apiGet`, `gtsApi`). No credentials sent. Product photos load via `<img src=".../api/products/...">`. |
| 5 | Models | 18 Mongoose models (Task, Goal, Note, Capacity, Schedule, Pattern, Message, Notification, Transaction, Lead, ContentItem, Product, ProductImage, BusinessProfile, NewsArticle, NewsRun, NewsSource, UserNewsPreference). No User. |
| 6 | CORS | `app.use(cors())`: every origin allowed, no credentials. |
| 7 | Config | `dotenv` + `config/env.js` (port, Mongo URI, timezone, planner settings). AI keys read in `services/ai/providerConfig.js`. `.env` is git-ignored and was never committed (checked). |
| 8 | Existing auth code | None. (`/api/sessions` is chat conversation history, unrelated to login.) The Lead app's login is not reused: it compares a plain env password and keeps a `localStorage` flag while its API stays open. |

## 2. Design

**Sessions, not JWTs.** Login creates a random 256-bit token. The browser keeps
it in an HttpOnly cookie; the database keeps only its SHA-256 hash
(`AuthSession`), with an expiry and a TTL index. The session is server-side, so:

- logout really ends it (a JWT would stay valid until it expires);
- a password reset signs out every device;
- no signing secret has to be configured, rotated or leaked;
- a stolen database copy holds no usable tokens.

**Password hashing: scrypt** (`crypto.scrypt`, built into Node: no native build and
no new package). Parameters N=2^15, r=8, p=3 are one of OWASP's recommended scrypt
settings; the parameters are stored with each hash so they can be raised later. A
16-byte random salt is used per password, and comparison uses `timingSafeEqual`.

**Cookie.** `HttpOnly`, `SameSite=Lax`, `Path=/`, 30-day sliding expiry
(extended at most once a day). In production it's also `Secure`, and named
`__Host-varsha_session` (a browser-enforced prefix: HTTPS only, no `Domain`,
path `/`).

**Same-site deployment.** The frontend (vercel.app) and backend (onrender.com) are
different sites, and browsers increasingly drop cookies between sites. So the
deployed frontend calls **`/api` on its own domain**, and `vercel.json` forwards
that to Render. The browser only ever talks to one site. Locally, `localhost:5173`
and `localhost:3000` count as the same site, so development works unchanged.

**Protection order in `app.js`:**
1. CORS (allow-list).
2. Origin check (CSRF).
3. `/api` responses marked `no-store`.
4. `/api/auth` (its own 10 KB body limit).
5. `requireAuth` on everything else under `/api`, **before** the 1 MB body parser.

So an anonymous request gets a 401 without having its body parsed. Unknown `/api`
paths also answer 401, so routes can't be discovered without logging in.
`GET /health` stays public.

**CSRF.** `SameSite=Lax` already keeps the cookie off cross-site POST/PATCH/DELETE
requests. As a second layer, state-changing requests whose `Origin` header isn't in
`CORS_ORIGINS` get a 403.

**Login.**
- Input is validated. Missing or malformed credentials get a 400 that says nothing
  about accounts.
- A wrong email or a wrong password get the **same** 401 message, and an unknown
  email still costs one scrypt run, so the timing doesn't reveal which emails exist.
- 10 failed attempts per IP in 15 minutes gives a 429 with `Retry-After`. The
  counter is in memory: it resets on restart, and one server instance is assumed.

**Account.** There's one account, created with `scripts/create-user.js`. The
password is typed at a hidden prompt (or piped in), never passed as an argument.
The script refuses to create a second account. `--reset-password` changes the
password and signs out every session. There is no signup endpoint.

**Product photos** stay behind login. Their `Cache-Control` changes from `public`
to `private`, so a CDN between the browser and the API can't cache a private photo
and serve it to someone else.

## 3. Limits and things to verify after deploying

- **Vercel forwarding.** Uploads (voice notes up to 10 MB, product photos up to
  5 MB), lead research (can take 10–30 s) and the first request after Render has
  gone to sleep (free tier cold start) all pass through Vercel's forwarding. Check
  each once in production. If Vercel rejects large uploads, or times out during a
  cold start, the fallback is to call Render directly with a cross-site cookie
  (`SameSite=None`). That works in Chrome, Firefox and Edge, but not Safari. It
  would be a small change in `sessions.js` and `app.js`'s `API`, and isn't done now.
- **The Render URL is still reachable directly.** Everything behind it needs a
  session now, but anyone can still try logins there (rate-limited per IP) and
  reach `/health`.
- **Rate limiting is in memory and per IP.** A restart clears it. Guessing from
  many IPs isn't capped globally; the defense there is scrypt plus a password of
  12+ characters. A global cap would let a stranger lock you out.
- **No ownership yet (Phase 1B).** Anyone signed in can see everything. Fine for
  one account, and the reason the create-user script refuses a second one.
- **No "sign out everywhere" button.** `--reset-password` does that from the
  command line.
- **Chat sessions** (`/api/sessions`, `Message.sessionId`) are still client-chosen
  IDs. They're behind login now; they get tied to the account in Phase 1B.
