const express = require('express');
const router = express.Router();
const businessController = require('../controllers/businessController');

router.get('/profile', businessController.getProfile);
router.put('/profile', businessController.updateProfile);

module.exports = router;
