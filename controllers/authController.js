const User = require('../models/User');
const sessions = require('../services/auth/sessions');
const loginLimiter = require('../services/auth/loginLimiter');
const { verifyPassword, dummyPasswordHash } = require('../services/auth/password');
const { normalizeEmail, MAX_PASSWORD_LENGTH } = require('../services/auth/accounts');

// Same answer for an unknown email and a wrong password.
const BAD_CREDENTIALS = 'Email or password is incorrect.';

function publicUser(user) {
  return { _id: user._id, email: user.email, name: user.name };
}

exports.login = async (req, res, next) => {
  try {
    const { email: rawEmail, password } = req.body || {};
    if (typeof rawEmail !== 'string' || !rawEmail.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }
    const email = normalizeEmail(rawEmail);
    if (!email || password.length > MAX_PASSWORD_LENGTH) {
      return res.status(400).json({ error: 'Enter a valid email address and password.' });
    }

    const limit = loginLimiter.check(req.ip);
    if (!limit.allowed) {
      res.set('Retry-After', String(limit.retryAfterSeconds));
      const minutes = Math.ceil(limit.retryAfterSeconds / 60);
      return res.status(429).json({ error: `Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
    }

    const user = await User.findOne({ email }).select('+passwordHash');
    // Always one scrypt run, account or not, so timing reveals nothing.
    const valid = await verifyPassword(password, user ? user.passwordHash : await dummyPasswordHash());
    if (!user || !valid) {
      loginLimiter.recordFailure(req.ip);
      return res.status(401).json({ error: BAD_CREDENTIALS });
    }
    loginLimiter.recordSuccess(req.ip);

    // A cookie from an earlier session in this browser is retired, not reused.
    await sessions.revokeSession(sessions.readSessionToken(req));
    const { token, session } = await sessions.createSession(user._id, { userAgent: req.get('user-agent') });
    sessions.setSessionCookie(res, token, session.expiresAt);
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
};

// Works whether or not the session is still valid: it always ends in "signed out".
exports.logout = async (req, res, next) => {
  try {
    await sessions.revokeSession(sessions.readSessionToken(req));
    sessions.clearSessionCookie(res);
    res.json({ status: 'signed out' });
  } catch (err) {
    next(err);
  }
};

// Behind requireAuth: who is signed in.
exports.me = (req, res) => {
  res.json({ user: publicUser(req.user) });
};
