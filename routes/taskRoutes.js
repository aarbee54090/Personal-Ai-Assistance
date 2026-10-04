const express = require('express');
const router = express.Router();
const taskController = require('../controllers/taskController');

router.post('/', taskController.createTask);
router.get('/', taskController.listTasks);
router.get('/today', taskController.getToday);
router.get('/agenda', taskController.getAgenda);
router.get('/:id', taskController.getOne);
router.patch('/:id', taskController.updateTask);
router.delete('/:id', taskController.deleteTask);
router.post('/:id/start', taskController.startTimer);
router.post('/:id/pause', taskController.pauseTimer);
router.post('/:id/stop', taskController.pauseTimer); // the old name, for pages loaded before the rename
router.post('/:id/complete', taskController.completeTask);
router.post('/:id/reopen', taskController.reopenTask);
router.post('/:id/postpone', taskController.postponeTask);

module.exports = router;
