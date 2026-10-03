// Server-side login sessions carried by an HttpOnly cookie. See
// docs/phase-1a-auth.md for why these aren't JWTs.

const crypto = require('crypto');
const AuthSession = require('../../models/AuthSession');
const env = require('../../config/env');

const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_BYTES = 32; // 256 bits
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url
// "__Host-" makes the browser insist on Secure + Path=/ + no Domain, so
// another subdomain can't plant or read it. Needs HTTPS, so production only.
const COOKIE_NAME = env.cookieSecure ? '__Host-varsha_session' : 'varsha_session';

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function lifetimeMs() {
  return env.sessionDays * DAY_MS;
}

async function createSession(userId, { userAgent = '' } = {}, now = new Date()) {
  const token = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
  const session = await AuthSession.create({
    userId,
    tokenHash: hashToken(token),
    expiresAt: new Date(now.getTime() + lifetimeMs()),
    refreshedAt: now,
    userAgent: String(userAgent).slice(0, 200),
  });
  return { token, session };
}

// The live session for a token, or null (malformed, unknown, or expired).
async function findSession(token, now = new Date()) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  return AuthSession.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: now } });
}

// Sliding expiry: someone who keeps using the app stays signed in. Written at
// most once a day. Returns true when the cookie should be re-sent.
async function touchSession(session, now = new Date()) {
  if (now - session.refreshedAt < DAY_MS) return false;
  session.refreshedAt = now;
  session.expiresAt = new Date(now.getTime() + lifetimeMs());
  await session.save();
  return true;
}

async function revokeSession(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return;
  await AuthSession.deleteOne({ tokenHash: hashToken(token) });
}

async function revokeAllForUser(userId) {
  const result = await AuthSession.deleteMany({ userId });
  return result.deletedCount;
}

// ---------- cookie ----------

function cookieOptions() {
  return { httpOnly: true, secure: env.cookieSecure, sameSite: 'lax', path: '/' };
}

function setSessionCookie(res, token, expiresAt) {
  res.cookie(COOKIE_NAME, token, { ...cookieOptions(), expires: expiresAt });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, cookieOptions());
}

// Minimal Cookie-header reader (no cookie-parser dependency needed).
function readSessionToken(req) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1 || part.slice(0, eq).trim() !== COOKIE_NAME) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

module.exports = {
  COOKIE_NAME,
  createSession,
  findSession,
  touchSession,
  revokeSession,
  revokeAllForUser,
  setSessionCookie,
  clearSessionCookie,
  readSessionToken,
  hashToken,
};
