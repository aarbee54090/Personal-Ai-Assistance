const cron = require('node-cron');
const { generateTodaysInstances } = require('../services/recurrenceService');

// Just after midnight -- generates today's instances from active recurring
// templates. Also called once at boot (see jobs/index.js) in case the server
// wasn't running at 00:01; generateTodaysInstances is idempotent either way.
function scheduleRecurringTasks() {
  cron.schedule('1 0 * * *', async () => {
    await generateTodaysInstances();
  });
}

module.exports = scheduleRecurringTasks;
