const express = require('express');
const router = express.Router();
const messageController = require('../controllers/messageController');

router.get('/', messageController.listMessages);
router.post('/', messageController.receiveMessage);

module.exports = router;
