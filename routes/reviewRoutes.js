const express = require('express');
const router = express.Router();
const reviewController = require('../controllers/reviewController');

// Manual trigger endpoints, useful for testing outside the cron schedule.
router.post('/evening', async (req, res, next) => {
  try {
    await reviewController.runEveningReview();
    res.json({ status: 'sent' });
  } catch (err) {
    next(err);
  }
});

router.post('/weekly', async (req, res, next) => {
  try {
    await reviewController.runWeeklyReview();
    res.json({ status: 'sent' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
