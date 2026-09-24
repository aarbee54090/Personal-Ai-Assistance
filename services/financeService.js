const Transaction = require('../models/Transaction');
const { todayDateString } = require('../utils/today');

// Shared by the REST summary endpoint and the chat context, so "how much did
// I spend this month" in chat uses exactly the numbers the Finance page shows.

const MONTH_PATTERN = /^\d{4}-\d{2}$/;

function currentMonth() {
  return todayDateString().slice(0, 7);
}

// [start, end) date-string range covering one YYYY-MM month.
function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { $gte: `${month}-01`, $lt: `${next}-01` };
}

async function monthSummary(month) {
  const transactions = await Transaction.find({ date: monthRange(month) });

  let income = 0;
  let expense = 0;
  const byCategoryMap = new Map();
  for (const t of transactions) {
    if (t.type === 'income') income += t.amount;
    else expense += t.amount;
    const key = `${t.type}|${t.category}`;
    byCategoryMap.set(key, (byCategoryMap.get(key) || 0) + t.amount);
  }

  const byCategory = [...byCategoryMap.entries()]
    .map(([key, total]) => {
      const [type, category] = key.split('|');
      return { type, category, total };
    })
    .sort((a, b) => b.total - a.total);

  return { month, income, expense, balance: income - expense, count: transactions.length, byCategory };
}

module.exports = { MONTH_PATTERN, currentMonth, monthRange, monthSummary };
