// Pure, deterministic block placement. Takes already-ranked candidates
// (priorityEngine already folds goal weight + impact + urgency into `score`)
// and available windows, and decides exactly where each task goes.
//
// No LLM involved here or anywhere downstream of it -- the AI's job stops at
// classification/estimation upstream of this module. See dailyPlanner.js.

const BUFFER_MINUTES = 10;
const ENERGY_RANK = { high: 0, medium: 1, low: 2 };
// Ties are common: many standalone tasks share the same default weight/impact.
// Only break a tie on energy when scores are this close, so a genuine
// priority difference is never overridden by energy preference.
const SCORE_EPSILON = 0.01;

function energyRank(task) {
  return ENERGY_RANK[task.energyRequired] ?? ENERGY_RANK.medium;
}

function isHardDeadline(task, dateStr) {
  if (!task.deadline) return false;
  const deadlineDay = new Date(task.deadline).toLocaleDateString('en-CA');
  return deadlineDay <= dateStr; // due today or overdue
}

function reasonFor(task, goal, hardDeadline, escalated) {
  const parts = [];
  if (hardDeadline) parts.push('deadline today');
  if (goal) parts.push(`${goal.weight.toLowerCase()}-priority goal`);
  if ((task.impact || 0) >= 4) parts.push('high impact');
  const energy = task.energyRequired || 'medium';
  if (energy === 'high') parts.push('high energy, scheduled early');
  if (escalated) parts.push('bumped up: kept getting pushed back');
  return parts.length ? parts.join(' + ') : 'available capacity';
}

// scored: [{ task, score, escalated? }] from priorityEngine.rankTasks,
// optionally boosted by dailyPlanner's pattern-based escalation (already
// filters to status:'pending')
// windows: [{ start: Date, end: Date }]
function buildSchedule(scored, windows, { dateStr, goalsById = new Map() } = {}) {
  const sorted = [...scored].sort((a, b) => {
    const aDeadline = isHardDeadline(a.task, dateStr);
    const bDeadline = isHardDeadline(b.task, dateStr);
    if (aDeadline !== bDeadline) return aDeadline ? -1 : 1;

    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > SCORE_EPSILON) return scoreDiff;

    return energyRank(a.task) - energyRank(b.task);
  });

  // One cursor per window, advanced as blocks are placed into it.
  const cursors = windows.map((w) => new Date(w.start));
  const blocks = [];
  const unscheduled = [];

  for (const { task, escalated } of sorted) {
    const durationMs = (task.effortMinutes || 60) * 60 * 1000;
    let placed = false;

    for (let i = 0; i < windows.length; i++) {
      const start = cursors[i];
      const end = new Date(start.getTime() + durationMs);

      if (end <= windows[i].end) {
        const goal = task.goalId ? goalsById.get(String(task.goalId)) : null;
        blocks.push({
          taskId: task._id,
          start,
          end,
          reason: reasonFor(task, goal, isHardDeadline(task, dateStr), escalated),
        });
        cursors[i] = new Date(end.getTime() + BUFFER_MINUTES * 60 * 1000);
        placed = true;
        break;
      }
    }

    if (!placed) {
      unscheduled.push({
        task,
        reason: windows.length === 0 ? 'no available time today' : 'does not fit remaining capacity',
      });
    }
  }

  return { blocks, unscheduled };
}

module.exports = { buildSchedule };
