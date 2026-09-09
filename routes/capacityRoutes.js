const express = require('express');
const router = express.Router();
const capacityController = require('../controllers/capacityController');

router.post('/today', capacityController.setToday);
router.get('/today', capacityController.getToday);

module.exports = router;
