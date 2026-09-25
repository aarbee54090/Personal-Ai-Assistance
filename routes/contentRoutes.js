const express = require('express');
const router = express.Router();
const contentController = require('../controllers/contentController');

router.get('/', contentController.listContent);
router.post('/', contentController.createContent);
router.post('/plan', contentController.planContent);
router.get('/:id', contentController.getContent);
router.patch('/:id', contentController.updateContent);
router.delete('/:id', contentController.deleteContent);
router.post('/:id/brief', contentController.writeBrief);
router.post('/:id/task', contentController.createTask);

module.exports = router;
