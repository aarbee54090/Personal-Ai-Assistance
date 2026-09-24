const express = require('express');
const router = express.Router();
const taskController = require('../controllers/taskController');

router.post('/', taskController.createTask);
router.get('/', taskController.listAll);
router.get('/pending', taskController.listPending);
router.get('/top', taskController.getTop);
router.get('/ranked', taskController.listRanked);
router.get('/:id', taskController.getOne);
router.patch('/:id/status', taskController.updateStatus);
router.patch('/:id', taskController.updateTask);
router.delete('/:id', taskController.deleteTask);

module.exports = router;
