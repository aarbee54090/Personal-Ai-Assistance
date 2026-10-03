const User = require('../models/User');
const sessions = require('../services/auth/sessions');

// Every private route: a live session cookie for an existing user, or 401.
// Sets req.user ({ _id, email, name }) and req.authSession.
async function requireAuth(req, res, next) {
  try {
    const token = sessions.readSessionToken(req);
    const session = token ? await sessions.findSession(token) : null;
    const user = session ? await User.findById(session.userId, 'email name') : null;
    if (!user) {
      if (token) sessions.clearSessionCookie(res); // a stale cookie: tell the browser to drop it
      return res.status(401).json({ error: 'Not signed in' });
    }
    if (await sessions.touchSession(session)) sessions.setSessionCookie(res, token, session.expiresAt);
    req.user = user;
    req.authSession = session;
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { requireAuth };
