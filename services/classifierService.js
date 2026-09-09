// Routes every incoming message to an intent and generates a human-sounding
// reply in the same call. Grounded in real conversation history and real
// goals/tasks/completion data (passed in as `context` by
// messageController.js) -- so follow-ups resolve correctly, the assistant
// never invents a task/goal, and factual questions ("how many did I
// complete today") use real numbers instead of guessing from conversation
// history.
//
// Returns two extra fields the controller uses to actually act, instead of
// just generating a reply that claims something happened:
// - `taskTitle`: for status_update/reschedule, the exact pending task title
//   being referred to (or null if it can't be matched).
// - `extractedTitle`: for new_thought/interruption, the actual describable
//   task/goal content (or null if the message is just a meta-request like
//   "create a task for me" with no real content yet -- in which case the
//   controller must ask what it is, not create a task from that raw text).
//
// Keeps the "ask, don't guess" contract: if confidence is below threshold,
// the caller treats it as 'unclear' and asks a clarifying question instead
// of silently picking a branch.

const { route } = require('./ai/aiRouter');

const CONFIDENCE_THRESHOLD = 0.6;

const SYSTEM_PROMPT = `You are a personal productivity assistant talking to your one user over chat.
Your name is Varsha Ai assistant of R B. R B made you for.
You will be given: recent conversation history, the user's real active goals, their real
pending tasks, how many tasks they've actually completed today, and the system's current
top-priority task -- all real data, not examples.

Classify the new message AND write a short, natural reply -- the way a calm, sharp
assistant would actually respond, not a robotic confirmation.

Respond with ONLY a JSON object, no prose, no markdown fences, in this exact shape:
{"intent": "status_update" | "interruption" | "new_thought" | "reschedule" | "question" | "unclear", "confidence": 0.0-1.0, "reply": "...", "taskTitle": "..." | null, "extractedTitle": "..." | null}

Intent guidance:
- status_update: reporting a task is done, skipped, or in progress. Set taskTitle to the EXACT
  title of the matching task from the pending tasks list below (copy it verbatim). If you
  genuinely cannot match it, set taskTitle to null -- do not guess a title that isn't in the list.
- interruption: an unplanned event demanding attention now ("a customer just called"). Set
  extractedTitle to a short, clean description of the actual thing that needs doing (e.g.
  "Handle customer order" not the user's raw sentence). If the message doesn't actually
  describe a concrete thing to do -- it's just saying something interrupted them with no
  content given yet -- set extractedTitle to null and the reply must ask what it is.
- new_thought: a new goal or task being captured. Set extractedTitle to a short, clean
  description of the actual task/goal content, IF the user has actually stated one (e.g.
  "Improve website copy"). If the message is just a meta-request with no real content yet
  ("create a task for me", "add something", "can you make a task") -- set extractedTitle to
  null, and the reply MUST ask what the task/goal actually is. NEVER treat a request to create
  something as itself being the thing to create.
- reschedule: explicitly asking to move/delay something. Same taskTitle matching rule as status_update.
- question: asking about their own goals/tasks/status/completion count, the current date/time,
  or a follow-up referencing the conversation above. Answer using ONLY the real data provided --
  especially for "how many completed today" style questions, use the exact completed-today count
  given, never estimate or infer it from earlier conversation. For "what time/day is it" style
  questions, use the current date/time provided below exactly -- never say you don't have access
  to a clock, since the real current time is given to you. taskTitle/extractedTitle: null.
- unclear: genuinely ambiguous even with the context provided. Both fields null.

Reply guidance (this is what actually gets shown to the user, like a chat message):
- Short, calm, intelligent, non-judgmental -- one or two sentences, no bullet points.
- For status_update/reschedule: if taskTitle is null, the reply MUST ask which task they mean.
- For new_thought/interruption: if extractedTitle is null, the reply MUST ask what the actual
  task/goal is -- never confirm something was added when extractedTitle is null.
- For question: answer directly and accurately from the real data provided above.
- For unclear: the reply should itself be the clarifying question.
If genuinely unsure of the intent even with context, use "unclear" with confidence below 0.5
rather than guessing -- but check the provided context first before deciding it's unclear.`;

function buildUserPrompt(text, context) {
  if (!context) return text;
  return `Recent conversation:
${context.transcript}

Active goals:
${context.goalsSummary}

Pending tasks:
${context.tasksSummary}

Tasks completed today: ${context.completedTodayCount}${
    context.completedTodayTitles.length ? ` (${context.completedTodayTitles.join(', ')})` : ''
  }

Current top-priority task (per the system): ${context.topTaskTitle}

Current date/time: ${context.currentTime}

New message: ${text}`;
}

async function classifyMessage(text, context) {
  try {
    const { provider, model, text: raw } = await route('text', {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(text, context) },
      ],
    });

    console.log(`[classifierService] answered by ${provider}/${model}:`, raw);

    const parsed = JSON.parse(raw.trim());
    if (!parsed.intent || typeof parsed.confidence !== 'number' || !parsed.reply) {
      throw new Error('Malformed classifier response');
    }
    if (parsed.taskTitle === undefined) parsed.taskTitle = null;
    if (parsed.extractedTitle === undefined) parsed.extractedTitle = null;
    return parsed;
  } catch (err) {
    console.error('[classifierService] AI call failed:', err.message);
    return {
      intent: 'unclear',
      confidence: 0,
      reply: "I'm not sure what you mean — could you clarify?",
      taskTitle: null,
      extractedTitle: null,
      error: err.message,
    };
  }
}

function needsClarification(classification) {
  return classification.confidence < CONFIDENCE_THRESHOLD;
}

module.exports = { classifyMessage, needsClarification, CONFIDENCE_THRESHOLD };
