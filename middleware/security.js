const env = require('../config/env');

// CORS: only the frontend's own origin(s) may call the API from a browser,
// with cookies. Requests with no Origin (curl, Postman, same-origin GETs)
// aren't a CORS matter -- login still decides what they can do.
const corsOptions = {
  origin(origin, callback) {
    callback(null, !origin || env.corsOrigins.includes(origin));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type'],
  maxAge: 600,
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// CSRF, second layer (SameSite=Lax is the first): a state-changing request
// sent by a browser from any other site is refused outright.
function originCheck(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin || env.corsOrigins.includes(origin)) return next();
  return res.status(403).json({ error: 'Requests from this site are not allowed.' });
}

// Private API responses must not be kept by a shared cache (a CDN/proxy in
// front of the API). Routes that want browser caching set their own header.
function noStore(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

module.exports = { corsOptions, originCheck, noStore };
