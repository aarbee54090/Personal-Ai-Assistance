const mongoose = require('mongoose');
const Transaction = require('../models/Transaction');
const { MONTH_PATTERN, currentMonth, monthRange, monthSummary } = require('../services/financeService');
const { todayDateString } = require('../utils/today');

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Validates the fields present in `body`. With `partial` (PATCH), missing
// fields are simply left alone; otherwise type and amount are required.
function buildFields(body, partial) {
  const fields = {};
  const errors = [];

  if (body.type !== undefined || !partial) {
    if (!['income', 'expense'].includes(body.type)) errors.push('type must be "income" or "expense"');
    else fields.type = body.type;
  }
  if (body.amount !== undefined || !partial) {
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) errors.push('amount must be a positive number');
    else fields.amount = Math.round(amount * 100) / 100;
  }
  if (body.category !== undefined) fields.category = String(body.category).trim().toLowerCase() || 'other';
  if (body.description !== undefined) fields.description = String(body.description).trim();
  if (body.date !== undefined && body.date !== null && body.date !== '') {
    if (!DATE_PATTERN.test(body.date)) errors.push('date must be YYYY-MM-DD');
    else fields.date = body.date;
  } else if (!partial) {
    fields.date = todayDateString();
  }

  return { fields, errors };
}

exports.createTransaction = async (req, res, next) => {
  try {
    const { fields, errors } = buildFields(req.body, false);
    if (errors.length) return res.status(400).json({ error: errors.join('; ') });
    const transaction = await Transaction.create(fields);
    res.status(201).json(transaction);
  } catch (err) {
    next(err);
  }
};

// Filters: ?month=YYYY-MM, ?type=income|expense, ?category=food. Newest first.
exports.listTransactions = async (req, res, next) => {
  try {
    const { month, type, category } = req.query;
    const filter = {};
    if (month) {
      if (!MONTH_PATTERN.test(month)) return res.status(400).json({ error: 'month must be YYYY-MM' });
      filter.date = monthRange(month);
    }
    if (type) filter.type = type;
    if (category) filter.category = String(category).toLowerCase();
    const transactions = await Transaction.find(filter).sort({ date: -1, createdAt: -1 });
    res.json(transactions);
  } catch (err) {
    next(err);
  }
};

exports.getSummary = async (req, res, next) => {
  try {
    const month = req.query.month || currentMonth();
    if (!MONTH_PATTERN.test(month)) return res.status(400).json({ error: 'month must be YYYY-MM' });
    res.json(await monthSummary(month));
  } catch (err) {
    next(err);
  }
};

exports.getTransaction = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Record not found' });
    const transaction = await Transaction.findById(req.params.id);
    if (!transaction) return res.status(404).json({ error: 'Record not found' });
    res.json(transaction);
  } catch (err) {
    next(err);
  }
};

exports.updateTransaction = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Record not found' });
    const { fields, errors } = buildFields(req.body, true);
    if (errors.length) return res.status(400).json({ error: errors.join('; ') });
    const transaction = await Transaction.findByIdAndUpdate(req.params.id, fields, { new: true, runValidators: true });
    if (!transaction) return res.status(404).json({ error: 'Record not found' });
    res.json(transaction);
  } catch (err) {
    next(err);
  }
};

exports.deleteTransaction = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Record not found' });
    const transaction = await Transaction.findByIdAndDelete(req.params.id);
    if (!transaction) return res.status(404).json({ error: 'Record not found' });
    res.json({ status: 'deleted' });
  } catch (err) {
    next(err);
  }
};
