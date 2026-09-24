const mongoose = require('mongoose');

// A single financial record (money in or out). `date` is a calendar-day
// string (YYYY-MM-DD, in env.timezone) like Capacity uses, not a timestamp --
// "I spent 500 yesterday" is about a day, not an instant, and string dates
// make month filtering a simple range compare.
const transactionSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['income', 'expense'], required: true },
    amount: { type: Number, required: true, min: 0.01 },
    category: { type: String, default: 'other', trim: true, lowercase: true },
    description: { type: String, default: '', trim: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/, index: true },
    source: { type: String, enum: ['manual', 'chat'], default: 'manual' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Transaction', transactionSchema);
