const express = require('express');
const router = express.Router();
const goalController = require('../controllers/goalController');

router.post('/', goalController.createGoal);
router.get('/', goalController.listGoals);
router.patch('/:id/weight', goalController.updateWeight);
router.patch('/:id/status', goalController.setStatus);
router.delete('/:id', goalController.deleteGoal);

module.exports = router;
