const express = require('express');
const router = express.Router();
const leadController = require('../controllers/leadController');

router.get('/', leadController.listLeads);
router.post('/', leadController.createLead);
router.post('/extract', leadController.extractLeads);
router.post('/bulk', leadController.bulkCreate);
router.get('/:id', leadController.getLead);
router.patch('/:id', leadController.updateLead);
router.delete('/:id', leadController.deleteLead);
router.post('/:id/follow-up', leadController.scheduleFollowUp);

module.exports = router;
