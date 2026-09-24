const express = require('express');
const router = express.Router();
const financeController = require('../controllers/financeController');

router.get('/summary', financeController.getSummary);
router.post('/transactions', financeController.createTransaction);
router.get('/transactions', financeController.listTransactions);
router.get('/transactions/:id', financeController.getTransaction);
router.patch('/transactions/:id', financeController.updateTransaction);
router.delete('/transactions/:id', financeController.deleteTransaction);

module.exports = router;
