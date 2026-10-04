const express = require('express');
const router = express.Router();
const aiStatusController = require('../controllers/aiStatusController');

router.get('/status', aiStatusController.getStatus);
router.post('/check', aiStatusController.checkKeys);
router.post('/test', aiStatusController.testModel);
router.post('/test-chain', aiStatusController.testChain);

module.exports = router;
