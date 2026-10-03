// Failed-login limit per client IP: after MAX_FAILURES wrong attempts within
// WINDOW_MS, further attempts from that IP get 429 until the window ends --
// even with the right password, so guessing can't continue in the meantime.
// A successful login clears the IP's count.
//
// Kept in memory: it resets on restart and assumes one server instance
// (true on Render's single instance). Per IP rather than per account, so
// someone else's failed attempts can't lock the owner out.

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_TRACKED = 5000;

const failures = new Map(); // ip -> { count, windowStart }

function current(key, now) {
  const entry = failures.get(key);
  if (!entry || now - entry.windowStart >= WINDOW_MS) return null;
  return entry;
}

// { allowed: true } or { allowed: false, retryAfterSeconds }
function check(key, now = Date.now()) {
  const entry = current(key, now);
  if (!entry || entry.count < MAX_FAILURES) return { allowed: true };
  return { allowed: false, retryAfterSeconds: Math.ceil((entry.windowStart + WINDOW_MS - now) / 1000) };
}

function recordFailure(key, now = Date.now()) {
  const entry = current(key, now) || { count: 0, windowStart: now };
  entry.count += 1;
  failures.set(key, entry);
  if (failures.size > MAX_TRACKED) {
    for (const [k, e] of failures) if (now - e.windowStart >= WINDOW_MS) failures.delete(k);
  }
}

function recordSuccess(key) {
  failures.delete(key);
}

function reset() {
  failures.clear();
}

module.exports = { check, recordFailure, recordSuccess, reset, WINDOW_MS, MAX_FAILURES };
