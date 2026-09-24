// Hybrid impact/effort estimation, per design doc Section 2.
// The AI estimates by default; the caller only asks the user when there's
// no history to calibrate against, the phrasing is ambiguous, or the
// estimate would flip the day's top recommendation.
//
// Now wired to the real AI router (services/ai/aiRouter.js).

const { route } = require('./ai/aiRouter');

const SYSTEM_PROMPT = `You estimate two numbers for a task under a personal productivity system.
Respond with ONLY a JSON object, no prose, no markdown fences:
{"impact": 1-5, "effortMinutes": <realistic minutes, e.g. 30/60/90/120>, "confidence": 0.0-1.0}

impact = how directly this task moves its stated goal forward (5 = central to the
goal's definition of done, 1 = barely related).
effortMinutes = a realistic time estimate in minutes for a single focused person to
complete it. Round to the nearest 15 minutes.
confidence = how sure you are in these numbers given the information available.
If the task or goal context is too vague to estimate responsibly, still return your
best guess but set confidence low (below 0.5) so the caller knows to double check.`;

async function estimateImpactAndEffort(taskTitle, goalContext) {
  const goalDescription = goalContext
    ? `Goal: "${goalContext.title}" (definition of done: ${goalContext.definitionOfDone || 'not specified'})`
    : 'This is a standalone task with no linked goal.';

  try {
    const { provider, model, text: raw } = await route('text', {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: `${goalDescription}\nTask: "${taskTitle}"` },
      ],
    });

    console.log(`[aiEstimationService] answered by ${provider}/${model}:`, raw);

    const parsed = JSON.parse(raw.trim());
    if (typeof parsed.impact !== 'number' || typeof parsed.effortMinutes !== 'number') {
      throw new Error('Malformed estimation response');
    }
    return parsed;
  } catch (err) {
    // Safe degrade: conservative mid-range defaults + low confidence, which
    // shouldAskUser() below will catch and route to a clarifying question.
    console.error('[aiEstimationService] AI call failed:', err.message);
    return { impact: 3, effortMinutes: 60, confidence: 0.3, error: err.message };
  }
}

function shouldAskUser({ confidence, wouldFlipTopRecommendation, hasHistory }) {
  if (!hasHistory) return true;
  if (wouldFlipTopRecommendation) return true;
  if (confidence < 0.5) return true;
  return false;
}

module.exports = { estimateImpactAndEffort, shouldAskUser };
