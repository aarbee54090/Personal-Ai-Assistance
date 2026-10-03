// Test harness: the real Express app against a throwaway local database,
// with every AI call stubbed out. It never reads MONGO_URI, so tests can't
// touch real data: the database is `varsha-test-<pid>` on TEST_MONGO_URI
// (default: local MongoDB) and is dropped when the file finishes.
//
// The server clock runs in UTC (like Render) while the user's timezone is
// Asia/Kathmandu (UTC+5:45), so anything that wrongly uses the server's
// timezone shows up. Set TEST_SERVER_TZ to try another server timezone.

process.env.TZ = process.env.TEST_SERVER_TZ || 'UTC';
process.env.DEFAULT_TIMEZONE = 'Asia/Kathmandu';
// Pinned so a local .env (loaded later by the app) can't change what's tested:
// dotenv never overrides a variable that is already set.
Object.assign(process.env, {
  NODE_ENV: 'test',
  CORS_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
  COOKIE_SECURE: 'false',
  TRUST_PROXY: '0',
  SESSION_DAYS: '30',
});

const verbose = !!process.env.TEST_VERBOSE;
if (!verbose) {
  // The app logs every AI answer and every handled error; keep test output readable.
  console.log = () => {};
  console.error = () => {};
}

const mongoose = require('mongoose');

// Patched before any module that destructures `route` is loaded.
const aiRouter = require('../services/ai/aiRouter');

let aiResponder = null;
const aiCalls = [];
aiRouter.route = async (type, payload) => {
  aiCalls.push({ type, payload });
  if (!aiResponder) throw new Error('AI is disabled in tests');
  const value = aiResponder(payload);
  return { provider: 'test', model: 'stub', text: typeof value === 'string' ? value : JSON.stringify(value) };
};

const app = require('../app');
const { createInitialUser } = require('../services/auth/accounts');
const loginLimiter = require('../services/auth/loginLimiter');

const BASE_URI = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017';
const DB_NAME = `varsha-test-${process.pid}`;
const TEST_USER = { email: 'owner@example.com', name: 'Test Owner', password: 'correct horse battery staple' };
// Accounts and sign-ins survive reset(), so every test runs signed in.
const AUTH_COLLECTIONS = new Set(['users', 'authsessions']);

let server = null;
let origin = null;
let baseUrl = null;
let sessionCookie = null; // "name=value", sent by api() unless told otherwise

async function start() {
  await mongoose.connect(BASE_URI, { dbName: DB_NAME, serverSelectionTimeoutMS: 5000 });
  if (!mongoose.connection.name.startsWith('varsha-test-')) {
    throw new Error(`Refusing to run tests against database "${mongoose.connection.name}"`);
  }
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  baseUrl = `${origin}/api`;

  await createInitialUser(TEST_USER);
  sessionCookie = await login();
}

// Signs in as the test user; returns the "name=value" session cookie.
async function login(email = TEST_USER.email, password = TEST_USER.password) {
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${await res.text()}`);
  return res.headers.get('set-cookie').split(';')[0];
}

async function stop() {
  if (mongoose.connection.readyState === 1 && mongoose.connection.name.startsWith('varsha-test-')) {
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function reset() {
  for (const [name, collection] of Object.entries(mongoose.connection.collections)) {
    if (!AUTH_COLLECTIONS.has(name)) await collection.deleteMany({});
  }
  aiResponder = null;
  aiCalls.length = 0;
  loginLimiter.reset();
}

// Signed in by default. { cookie: null } sends no cookie; { cookie: '...' }
// sends that one; { headers } adds headers (e.g. Origin).
async function api(method, path, body, { cookie = sessionCookie, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, body: data, headers: res.headers };
}

// A one-off weekly (free-time) task unless `fields` say otherwise.
async function createTask(fields = {}) {
  const res = await api('POST', '/tasks', { kind: 'weekly', repeat: 'once', ...fields });
  if (res.status !== 201) throw new Error(`createTask failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

// Sends a chat message; the classifier "answers" with `classification`
// (any field left out is filled with null by the real classifierService).
async function chat(text, classification, { sessionId = 'test-session' } = {}) {
  aiResponder = () => ({ confidence: 0.95, reply: 'One sec.', ...classification });
  return api('POST', '/messages', { text, sessionId });
}

module.exports = {
  start,
  stop,
  reset,
  api,
  login,
  createTask,
  chat,
  aiCalls,
  mongoose,
  app,
  TEST_USER,
  DB_NAME,
  BASE_URI,
  get sessionCookie() {
    return sessionCookie;
  },
  get origin() {
    return origin;
  },
  setAiResponder: (fn) => {
    aiResponder = fn;
  },
};
