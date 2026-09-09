const express = require('express');
const router = express.Router();
const sessionController = require('../controllers/sessionController');

router.get('/', sessionController.list);
router.delete('/:sessionId', sessionController.deleteSession);

module.exports = router;
