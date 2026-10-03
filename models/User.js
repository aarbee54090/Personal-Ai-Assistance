const mongoose = require('mongoose');

// The account that signs in. Single-user for now: created only by
// scripts/create-user.js (there is no signup endpoint). Records aren't owned
// by a user yet -- that's Phase 1B.
const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, default: '', trim: true },
    // "scrypt$N$r$p$salt$hash" -- see services/auth/password.js. Never
    // selected unless asked for, so it can't leak into a response by accident.
    passwordHash: { type: String, required: true, select: false },
    passwordChangedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

userSchema.set('toJSON', {
  transform(doc, ret) {
    delete ret.passwordHash;
    return ret;
  },
});

module.exports = mongoose.model('User', userSchema);
