const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { requireAuth } = require('../middleware/auth');

// Mounted before the login check in app.js. There is no signup route: the
// account is created with scripts/create-user.js.
router.use(express.json({ limit: '10kb' }));

router.post('/login', authController.login);
router.post('/logout', authController.logout);
router.get('/me', requireAuth, authController.me);

module.exports = router;
