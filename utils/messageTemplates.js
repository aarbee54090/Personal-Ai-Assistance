// Exact wording patterns from design doc Section 9.
// Tone: short, calm, intelligent, non-judgmental.

module.exports = {
  morning: (hours, topTaskTitle) =>
    `\u2600\ufe0f You have ${hours} hours today.\n#1: ${topTaskTitle}.\nThis has the highest impact right now.`,

  reminder: (taskTitle) => `\ud83d\udd14 ${taskTitle}.\nStill doing this, or move it?`,

  evening: (completedCount, pendingCount) =>
    `\ud83c\udf19 Quick review:\n\u2705 ${completedCount} completed\n\u23f3 ${pendingCount} pending\nWant to move the pending tasks to tomorrow?`,

  proactive: (message) => `\ud83e\udde0 ${message}`,
};
