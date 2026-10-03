const express = require('express');
const router = express.Router();
const timeLogController = require('../controllers/timeLogController');

router.get('/', timeLogController.listLogs);
router.patch('/:id', timeLogController.updateLog);
router.delete('/:id', timeLogController.deleteLog);

module.exports = router;
