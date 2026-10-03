// Exact wording patterns from design doc Section 9.
// Tone: short, calm, intelligent, non-judgmental.

function fmtDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

module.exports = {
  fmtDuration,

  reminder: (taskTitle) => `🔔 Next up: ${taskTitle}.\nStart it now, or postpone it?`,

  // open: [{ title, missedDays }] -- daily tasks still due today.
  evening: ({ dailyDone, dailyTotal, trackedSeconds, open }) => {
    const lines = [`🌙 Today: ${dailyDone} of ${dailyTotal} daily task${dailyTotal === 1 ? '' : 's'} done · ${fmtDuration(trackedSeconds)} tracked.`];
    if (open.length) {
      lines.push(`Still open: ${open.map((t) => (t.missedDays ? `${t.title} (missed ${t.missedDays} day${t.missedDays === 1 ? '' : 's'})` : t.title)).join(', ')}.`);
      lines.push("Anything left tonight carries over to tomorrow as missed.");
    } else if (dailyTotal) {
      lines.push('Every daily task is done. ✅');
    }
    return lines.join('\n');
  },

  proactive: (message) => `🧠 ${message}`,
};
