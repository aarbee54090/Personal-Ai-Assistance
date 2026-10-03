const mongoose = require('mongoose');

// One signed-in browser. The cookie holds a random token; only its SHA-256
// hash is stored, so a copy of the database holds no usable sessions.
// Deleting the document signs that browser out. (Not to be confused with
// chat "sessions", which are just a sessionId on Messages.)
const authSessionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    // Last time expiresAt was pushed forward (at most once a day).
    refreshedAt: { type: Date, required: true },
    userAgent: { type: String, default: '' },
  },
  { timestamps: true }
);

// MongoDB removes expired sessions by itself (within about a minute); the
// auth check also compares expiresAt, so an expired one never works.
authSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('AuthSession', authSessionSchema);
