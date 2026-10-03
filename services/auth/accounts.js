// Creating the one account and changing its password. Used by
// scripts/create-user.js; there is deliberately no HTTP endpoint for either.

const User = require('../../models/User');
const { hashPassword } = require('./password');
const { revokeAllForUser } = require('./sessions');

const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function accountError(message) {
  return Object.assign(new Error(message), { status: 400 });
}

// Lower-cased, trimmed email, or null if it isn't one.
function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null;
}

function checkNewPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw accountError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw accountError(`The password must be at most ${MAX_PASSWORD_LENGTH} characters.`);
  }
}

// Single-user system: refuses if any account already exists.
async function createInitialUser({ email, name = '', password }) {
  const normalized = normalizeEmail(email);
  if (!normalized) throw accountError('That email address does not look right.');
  checkNewPassword(password);
  const existing = await User.findOne({}, 'email');
  if (existing) {
    throw accountError(`An account already exists (${existing.email}). Use --reset-password to change its password.`);
  }
  const user = await User.create({
    email: normalized,
    name: String(name || '').trim().slice(0, 100),
    passwordHash: await hashPassword(password),
    passwordChangedAt: new Date(),
  });
  return user;
}

// New password + every existing session signed out.
async function resetPassword({ email, password }) {
  const normalized = normalizeEmail(email);
  if (!normalized) throw accountError('That email address does not look right.');
  checkNewPassword(password);
  const user = await User.findOne({ email: normalized });
  if (!user) throw accountError(`No account with the email ${normalized}.`);
  user.passwordHash = await hashPassword(password);
  user.passwordChangedAt = new Date();
  await user.save();
  const signedOut = await revokeAllForUser(user._id);
  return { user, signedOut };
}

module.exports = {
  createInitialUser,
  resetPassword,
  normalizeEmail,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
};
