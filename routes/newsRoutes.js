const express = require('express');
const router = express.Router();
const newsController = require('../controllers/newsController');

router.get('/feed', newsController.getFeed);
router.get('/digest', newsController.getDigest);
router.post('/digest/send', newsController.sendDigestNow);
router.get('/status', newsController.getStatus);
router.post('/refresh', newsController.refresh);
router.post('/articles/:id/feedback', newsController.feedback);
router.get('/preferences', newsController.getPreferences);
router.patch('/preferences', newsController.updatePreferences);
router.get('/sources', newsController.listSources);
router.patch('/sources/:id', newsController.updateSource);

module.exports = router;
