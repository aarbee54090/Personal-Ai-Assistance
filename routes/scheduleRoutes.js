const express = require('express');
const router = express.Router();
const scheduleController = require('../controllers/scheduleController');

router.get('/today', scheduleController.getToday);
router.post('/today/recalculate', scheduleController.recalculateToday);
router.post('/today/fixed-commitment', scheduleController.insertFixedCommitment);

module.exports = router;
