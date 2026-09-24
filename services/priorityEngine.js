// The core scoring formula from the design doc, Section 2:
//   score = (goal_weight * task_impact * urgency_multiplier) / effort_minutes
//
// Capacity filters the ranked list rather than being folded into the
// score itself -- a high-score task that doesn't fit today's available
// time is not a good recommendation.

const WEIGHT_MAP = { High: 3, Medium: 2, Low: 1 };
const STANDALONE_DEFAULT_WEIGHT = 2; // treated like a Medium-priority goal

function urgencyMultiplier(deadline) {
  if (!deadline) return 1.0;
  const daysLeft = (new Date(deadline) - Date.now()) / (1000 * 60 * 60 * 24);
  if (daysLeft <= 1) return 3.0;
  if (daysLeft <= 3) return 2.0;
  return 1.0;
}

function scoreTask(task, goal) {
  const goalWeightValue = goal ? WEIGHT_MAP[goal.weight] : STANDALONE_DEFAULT_WEIGHT;
  const impact = task.impact || 3; // default mid estimate if not yet set
  const effortMinutes = task.effortMinutes || 60;
  const urgency = urgencyMultiplier(task.deadline);

  return (goalWeightValue * impact * urgency) / effortMinutes;
}

// tasks: array of Task docs, goalsById: Map<goalId, Goal doc>, capacityHours: number
function rankTasks(tasks, goalsById, capacityHours) {
  const scored = tasks
    .filter((t) => t.status === 'pending')
    .map((t) => ({
      task: t,
      score: scoreTask(t, t.goalId ? goalsById.get(String(t.goalId)) : null),
    }))
    .sort((a, b) => b.score - a.score);

  if (capacityHours == null) return scored;

  // Return the highest-scoring task(s) that actually fit today's capacity.
  const capacityMinutes = capacityHours * 60;
  return scored.filter((s) => (s.task.effortMinutes || 60) <= capacityMinutes);
}

function getTopTask(tasks, goalsById, capacityHours) {
  const ranked = rankTasks(tasks, goalsById, capacityHours);
  return ranked.length ? ranked[0].task : null;
}

module.exports = { scoreTask, rankTasks, getTopTask, WEIGHT_MAP };
