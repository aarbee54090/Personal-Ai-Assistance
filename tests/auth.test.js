// Phase 1A: authentication.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const h = require('./helpers');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const Task = require('../models/Task');
const { hashPassword, verifyPassword } = require('../services/auth/password');
const { createInitialUser, resetPassword } = require('../services/auth/accounts');
const { COOKIE_NAME, hashToken } = require('../services/auth/sessions');

before(h.start);
after(h.stop);
beforeEach(h.reset);

const BAD_CREDENTIALS = 'Email or password is incorrect.';
const login = (body, opts) => h.api('POST', '/auth/login', body, { cookie: null, ...opts });
const tokenOf = (cookie) => cookie.split('=')[1];

// ---------- login ----------

test('login success: HttpOnly, SameSite=Lax session cookie; no password data in the response', async () => {
  const res = await login({ email: h.TEST_USER.email, password: h.TEST_USER.password });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body.user).sort(), ['_id', 'email', 'name']);
  assert.equal(res.body.user.email, h.TEST_USER.email);

  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, new RegExp(`^${COOKIE_NAME}=[A-Za-z0-9_-]{43};`));
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, /Path=\//);
  const expires = new Date(/Expires=([^;]+)/i.exec(setCookie)[1]);
  const days = (expires - Date.now()) / 86400000;
  assert.ok(days > 29 && days <= 30, `about 30 days, got ${days}`);
  assert.doesNotMatch(setCookie, /Secure/i, 'no Secure flag on http://localhost in development');
});

test('only a hash of the session token is stored', async () => {
  const res = await login({ email: h.TEST_USER.email, password: h.TEST_USER.password });
  const token = tokenOf(res.headers.get('set-cookie').split(';')[0]);
  const stored = await AuthSession.findOne({ tokenHash: hashToken(token) }).lean();
  assert.ok(stored);
  assert.ok(!JSON.stringify(stored).includes(token), 'the raw token is nowhere in the stored session');
});

test('login: email is case- and space-insensitive', async () => {
  const res = await login({ email: '  OWNER@Example.COM ', password: h.TEST_USER.password });
  assert.equal(res.status, 200);
});

test('wrong password and unknown email get the same 401 and no cookie', async () => {
  const wrong = await login({ email: h.TEST_USER.email, password: 'not the password' });
  const unknown = await login({ email: 'nobody@example.com', password: h.TEST_USER.password });
  for (const res of [wrong, unknown]) {
    assert.equal(res.status, 401);
    assert.equal(res.body.error, BAD_CREDENTIALS);
    assert.equal(res.headers.get('set-cookie'), null);
  }
});

test('missing or malformed credentials: 400, nothing about accounts revealed', async () => {
  const cases = [
    {},
    { email: h.TEST_USER.email },
    { password: h.TEST_USER.password },
    { email: '', password: '' },
    { email: 123, password: h.TEST_USER.password },
    { email: [h.TEST_USER.email], password: h.TEST_USER.password },
    { email: h.TEST_USER.email, password: { $ne: null } }, // NoSQL-operator attempt
    { email: { $gt: '' }, password: h.TEST_USER.password },
    { email: 'not-an-email', password: h.TEST_USER.password },
    { email: h.TEST_USER.email, password: 'x'.repeat(1025) },
  ];
  for (const body of cases) {
    const res = await login(body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assert.doesNotMatch(res.body.error, /exist|found|unknown/i);
    assert.equal(res.headers.get('set-cookie'), null);
  }
  const broken = await login('{"email": ');
  assert.equal(broken.status, 400, 'malformed JSON');
});

// ---------- protected routes ----------

// Every route registered in routes/*.js, at the path app.js mounts it on.
function allRoutes() {
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const files = Object.fromEntries([...appSource.matchAll(/const (\w+) = require\('\.\/routes\/(\w+)'\)/g)].map((m) => [m[1], m[2]]));
  const mounts = [...appSource.matchAll(/app\.use\('(\/api\/[\w-]+)',\s*(\w+)\)/g)].map((m) => ({ base: m[1], file: files[m[2]] }));
  const routeFiles = fs.readdirSync(path.join(__dirname, '..', 'routes')).map((f) => f.replace(/\.js$/, ''));
  assert.deepEqual(mounts.map((m) => m.file).sort(), routeFiles.sort(), 'every routes/ file is mounted in app.js');

  const routes = [];
  for (const { base, file } of mounts) {
    const router = require(`../routes/${file}`);
    for (const layer of router.stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods)) {
        const p = layer.route.path.replace(/:\w+/g, '64b000000000000000000001');
        routes.push({ method: method.toUpperCase(), path: `${base}${p === '/' ? '' : p}` });
      }
    }
  }
  return routes;
}

const PUBLIC = new Set(['POST /api/auth/login', 'POST /api/auth/logout']);

test('every API route except login/logout answers 401 without a session', async () => {
  const routes = allRoutes();
  assert.ok(routes.length > 60, `found ${routes.length} routes`);
  const open = [];
  for (const { method, path: p } of routes) {
    if (PUBLIC.has(`${method} ${p}`)) continue;
    const res = await h.api(method, p.replace(/^\/api/, ''), method === 'GET' ? undefined : {}, { cookie: null });
    if (res.status !== 401) open.push(`${method} ${p} -> ${res.status}`);
  }
  assert.deepEqual(open, [], 'routes reachable without signing in');
  // Unknown paths don't reveal what exists either.
  assert.equal((await h.api('GET', '/no-such-thing', undefined, { cookie: null })).status, 401);
  // No data was written by any of those requests.
  assert.equal(await Task.countDocuments(), 0);
});

test('/health stays public', async () => {
  const res = await fetch(`${h.origin}/health`);
  assert.equal(res.status, 200);
});

test('authenticated requests work, and /auth/me says who is signed in', async () => {
  assert.equal((await h.api('GET', '/tasks')).status, 200);
  const created = await h.api('POST', '/tasks', { title: 'Signed-in task', impact: 3, effortMinutes: 30 });
  assert.equal(created.status, 201);
  const me = await h.api('GET', '/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, h.TEST_USER.email);
  assert.equal(me.body.user.passwordHash, undefined);
});

test('an anonymous oversized body is refused by login before it is parsed', async () => {
  const big = JSON.stringify({ title: 'x'.repeat(2 * 1024 * 1024) });
  const res = await h.api('POST', '/tasks', big, { cookie: null });
  assert.equal(res.status, 401); // not 413: the body was never read
});

test('there is no signup route', async () => {
  for (const p of ['/auth/signup', '/auth/register', '/users']) {
    const res = await h.api('POST', p, { email: 'new@example.com', password: 'another long password' });
    assert.equal(res.status, 404, p);
  }
  assert.equal(await User.countDocuments(), 1);
});

// ---------- logout ----------

test('logout ends the session server-side and clears the cookie', async () => {
  const cookie = await h.login();
  assert.equal((await h.api('GET', '/tasks', undefined, { cookie })).status, 200);

  const res = await h.api('POST', '/auth/logout', undefined, { cookie });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), new RegExp(`${COOKIE_NAME}=;.*Expires=Thu, 01 Jan 1970`, 'i'));

  // The same cookie, replayed after logout, no longer works.
  assert.equal((await h.api('GET', '/tasks', undefined, { cookie })).status, 401);
  assert.equal(await AuthSession.countDocuments({ tokenHash: hashToken(tokenOf(cookie)) }), 0);
  // Other sessions are unaffected.
  assert.equal((await h.api('GET', '/tasks')).status, 200);
});

test('logout without a session still answers "signed out"', async () => {
  const res = await h.api('POST', '/auth/logout', undefined, { cookie: null });
  assert.equal(res.status, 200);
});

// ---------- invalid sessions ----------

test('invalid, tampered, expired and orphaned sessions are refused', async () => {
  const cookie = await h.login();
  const token = tokenOf(cookie);
  const flipped = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
  const unknownToken = crypto.randomBytes(32).toString('base64url');

  for (const bad of [`${COOKIE_NAME}=garbage`, `${COOKIE_NAME}=${flipped}`, `${COOKIE_NAME}=${unknownToken}`, `other=${token}`]) {
    const res = await h.api('GET', '/tasks', undefined, { cookie: bad });
    assert.equal(res.status, 401, bad);
  }
  // A stale cookie is also told to go away.
  const stale = await h.api('GET', '/tasks', undefined, { cookie: `${COOKIE_NAME}=${unknownToken}` });
  assert.match(stale.headers.get('set-cookie') || '', /Expires=Thu, 01 Jan 1970/i);

  // Expired
  await AuthSession.updateOne({ tokenHash: hashToken(token) }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await h.api('GET', '/tasks', undefined, { cookie })).status, 401);

  // Session whose user no longer exists
  const other = await User.create({ email: 'gone@example.com', passwordHash: await hashPassword('temporary password 1') });
  const orphanCookie = await h.login('gone@example.com', 'temporary password 1');
  await User.deleteOne({ _id: other._id });
  assert.equal((await h.api('GET', '/tasks', undefined, { cookie: orphanCookie })).status, 401);
});

test('sliding expiry: an active session is extended at most once a day', async () => {
  const cookie = await h.login();
  const tokenHash = hashToken(tokenOf(cookie));

  const fresh = await h.api('GET', '/tasks', undefined, { cookie });
  assert.equal(fresh.headers.get('set-cookie'), null, 'no rewrite within the first day');

  const twoDaysAgo = new Date(Date.now() - 2 * 86400000);
  await AuthSession.updateOne({ tokenHash }, { $set: { refreshedAt: twoDaysAgo, expiresAt: new Date(Date.now() + 5 * 86400000) } });
  const res = await h.api('GET', '/tasks', undefined, { cookie });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), new RegExp(`^${COOKIE_NAME}=`));
  const session = await AuthSession.findOne({ tokenHash });
  assert.ok(session.expiresAt - Date.now() > 29 * 86400000, 'pushed back to ~30 days');
});

test('logging in again retires the session cookie the browser already had', async () => {
  const first = await h.login();
  const res = await login({ email: h.TEST_USER.email, password: h.TEST_USER.password }, { cookie: first });
  assert.equal(res.status, 200);
  assert.equal((await h.api('GET', '/tasks', undefined, { cookie: first })).status, 401);
});

// ---------- rate limiting ----------

test('10 failed logins from one IP -> 429, even with the right password', async () => {
  for (let i = 0; i < 10; i += 1) {
    assert.equal((await login({ email: h.TEST_USER.email, password: `wrong ${i}` })).status, 401);
  }
  const blocked = await login({ email: h.TEST_USER.email, password: h.TEST_USER.password });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.match(blocked.body.error, /Too many sign-in attempts/);
  assert.equal(blocked.headers.get('set-cookie'), null);
});

test('a successful login clears the failure count', async () => {
  for (let i = 0; i < 9; i += 1) await login({ email: h.TEST_USER.email, password: 'wrong' });
  assert.equal((await login({ email: h.TEST_USER.email, password: h.TEST_USER.password })).status, 200);
  for (let i = 0; i < 9; i += 1) await login({ email: h.TEST_USER.email, password: 'wrong' });
  assert.equal((await login({ email: h.TEST_USER.email, password: h.TEST_USER.password })).status, 200);
});

// ---------- CORS and CSRF ----------

test('CORS: the frontend origin may send credentials; other sites get no CORS headers', async () => {
  const allowed = 'http://localhost:5173';
  const ok = await fetch(`${h.origin}/api/tasks`, { method: 'OPTIONS', headers: { Origin: allowed, 'Access-Control-Request-Method': 'POST' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), allowed);
  assert.equal(ok.headers.get('access-control-allow-credentials'), 'true');

  const evil = await fetch(`${h.origin}/api/tasks`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);

  const get = await h.api('GET', '/tasks', undefined, { headers: { Origin: 'https://evil.example' } });
  assert.equal(get.headers.get('access-control-allow-origin'), null, "the browser won't let that site read the response");
});

test('CSRF: a state-changing request from another site is refused, even with a valid cookie', async () => {
  const res = await h.api('POST', '/tasks', { title: 'Forged', impact: 3, effortMinutes: 30 }, { headers: { Origin: 'https://evil.example' } });
  assert.equal(res.status, 403);
  assert.equal(await Task.countDocuments({ title: 'Forged' }), 0);

  const fromApp = await h.api('POST', '/tasks', { title: 'From the app', impact: 3, effortMinutes: 30 }, { headers: { Origin: 'http://localhost:5173' } });
  assert.equal(fromApp.status, 201);

  const loginCsrf = await login({ email: h.TEST_USER.email, password: h.TEST_USER.password }, { headers: { Origin: 'https://evil.example' } });
  assert.equal(loginCsrf.status, 403);
});

test('API responses are not cacheable by shared caches', async () => {
  assert.equal((await h.api('GET', '/tasks')).headers.get('cache-control'), 'no-store');
  assert.equal((await h.api('GET', '/tasks/today')).headers.get('cache-control'), 'no-store');
});

// ---------- passwords and the account ----------

test('password hashing: scrypt, salted, verifies only the right password', async () => {
  const a = await hashPassword('a long test password');
  const b = await hashPassword('a long test password');
  assert.match(a, /^scrypt\$32768\$8\$3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.notEqual(a, b, 'different salt each time');
  assert.equal(await verifyPassword('a long test password', a), true);
  assert.equal(await verifyPassword('a long test passworD', a), false);
  // The same text typed as composed vs decomposed Unicode still matches.
  const composed = await hashPassword('café password 123');
  assert.equal(await verifyPassword('café password 123', composed), true);
  // Broken or hostile stored values are just "no", never an exception.
  const key64 = Buffer.alloc(64).toString('base64');
  for (const bad of [
    null,
    '',
    'plain',
    'scrypt$1$1$1$$',
    'scrypt$3$8$1$c2FsdA==$aGFzaA==', // wrong key length
    `scrypt$3$8$1$c2FsdA==$${key64}`, // N not a power of two (scrypt itself would throw)
    `scrypt$${2 ** 30}$8$1$c2FsdA==$${key64}`, // would need 1 TiB of memory
  ]) {
    assert.equal(await verifyPassword('anything', bad), false, String(bad));
  }
});

test('single account: a second account is refused; reset signs out every session', async () => {
  await assert.rejects(createInitialUser({ email: 'second@example.com', password: 'another long password' }), /already exists/);
  await assert.rejects(resetPassword({ email: h.TEST_USER.email, password: 'short' }), /at least 12/);

  const cookie = await h.login();
  const { signedOut } = await resetPassword({ email: h.TEST_USER.email, password: 'a brand new long password' });
  assert.ok(signedOut >= 1);
  assert.equal((await h.api('GET', '/tasks', undefined, { cookie })).status, 401);
  assert.equal((await login({ email: h.TEST_USER.email, password: h.TEST_USER.password })).status, 401, 'old password');
  assert.equal((await login({ email: h.TEST_USER.email, password: 'a brand new long password' })).status, 200);

  // Put the shared test password back for the other tests.
  await resetPassword({ email: h.TEST_USER.email, password: h.TEST_USER.password });
});

// ---------- production settings ----------

// Runs `code` in a fresh Node process with production-like env vars. MONGO_URI
// points nowhere, so nothing here can ever reach a real database.
function inProduction(extraEnv, code) {
  const env = { ...process.env, NODE_ENV: 'production', CORS_ORIGINS: '', COOKIE_SECURE: '', TRUST_PROXY: '', MONGO_URI: 'mongodb://127.0.0.1:1/never', ...extraEnv };
  return spawnSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8', timeout: 30000 });
}

test('production refuses unsafe settings; secure settings pass', () => {
  const problems = (extra) => JSON.parse(inProduction(extra, "console.log(JSON.stringify(require('./config/env').productionConfigProblems()))").stdout);
  assert.match(problems({}).join(' '), /CORS_ORIGINS must list/);
  assert.match(problems({ CORS_ORIGINS: 'http://app.example.com' }).join(' '), /must be https/);
  assert.match(problems({ CORS_ORIGINS: 'https://app.example.com', COOKIE_SECURE: 'false' }).join(' '), /COOKIE_SECURE/);
  assert.deepEqual(problems({ CORS_ORIGINS: 'https://app.example.com' }), []);
});

test('server.js will not start in production without CORS_ORIGINS', () => {
  const env = { ...process.env, NODE_ENV: 'production', CORS_ORIGINS: '', MONGO_URI: 'mongodb://127.0.0.1:1/never' };
  const out = spawnSync(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8', timeout: 30000 });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /Refusing to start in production/);
  assert.doesNotMatch(out.stdout, /MongoDB connected|running on port/);
});

test('production cookie: Secure, HttpOnly, SameSite=Lax, "__Host-" name; trusts one proxy', () => {
  const out = inProduction(
    { CORS_ORIGINS: 'https://app.example.com' },
    `const s = require('./services/auth/sessions');
     const env = require('./config/env');
     let seen; s.setSessionCookie({ cookie: (name, value, options) => { seen = { name, options }; } }, 'tok', new Date());
     console.log(JSON.stringify({ ...seen, trustProxy: env.trustProxy }));`
  );
  const { name, options, trustProxy } = JSON.parse(out.stdout);
  assert.equal(name, '__Host-varsha_session');
  assert.equal(options.secure, true);
  assert.equal(options.httpOnly, true);
  assert.equal(options.sameSite, 'lax');
  assert.equal(options.path, '/');
  assert.equal(options.domain, undefined, '__Host- cookies must not set a Domain');
  assert.equal(trustProxy, 1);
});

test('scripts/create-user.js creates the account once, and resets its password', async () => {
  const dbName = `${h.DB_NAME}-script`;
  const run = (args, password) =>
    spawnSync(process.execPath, ['scripts/create-user.js', ...args], {
      cwd: path.join(__dirname, '..'),
      input: `${password}\n`,
      encoding: 'utf8',
      env: { ...process.env, MONGO_URI: `${h.BASE_URI}/${dbName}` },
    });
  const conn = h.mongoose.createConnection(`${h.BASE_URI}/${dbName}`);
  try {
    let out = run(['--email', 'Me@Example.com', '--name', 'Script User'], 'a script-made password');
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /Account created: me@example.com/);
    const user = await conn.collection('users').findOne({ email: 'me@example.com' });
    assert.equal(user.name, 'Script User');
    assert.equal(await verifyPassword('a script-made password', user.passwordHash), true);
    assert.ok(!JSON.stringify(user).includes('a script-made password'));

    out = run(['--email', 'other@example.com'], 'yet another long password');
    assert.equal(out.status, 1);
    assert.match(out.stderr, /already exists/);

    out = run(['--email', 'me@example.com', '--reset-password'], 'short');
    assert.equal(out.status, 1);
    assert.match(out.stderr, /at least 12/);

    out = run(['--email', 'me@example.com', '--reset-password'], 'the replacement password');
    assert.equal(out.status, 0, out.stderr);
    const updated = await conn.collection('users').findOne({ email: 'me@example.com' });
    assert.equal(await verifyPassword('the replacement password', updated.passwordHash), true);
  } finally {
    await conn.dropDatabase();
    await conn.close();
  }
});
