const Capacity = require('../models/Capacity');
const { todayDateString: todayKey } = require('../utils/today');

exports.setToday = async (req, res, next) => {
  try {
    const { hours } = req.body;
    const capacity = await Capacity.findOneAndUpdate(
      { date: todayKey() },
      { hours },
      { upsert: true, new: true }
    );
    res.json(capacity);
  } catch (err) {
    next(err);
  }
};

exports.getToday = async (req, res, next) => {
  try {
    const capacity = await Capacity.findOne({ date: todayKey() });
    res.json(capacity || { date: todayKey(), hours: null });
  } catch (err) {
    next(err);
  }
};

exports.todayKey = todayKey;
