const Message = require('../models/Message');
const Notification = require('../models/Notification');
const Goal = require('../models/Goal');
const Task = require('../models/Task');
const Capacity = require('../models/Capacity');
const { classifyMessage, needsClarification } = require('../services/classifierService');
const { sendClarification, sendAssistantReply } = require('../services/notificationService');
const { estimateImpactAndEffort } = require('../services/aiEstimationService');
const { getTopTask } = require('../services/priorityEngine');
const env = require('../config/env');

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

// Recent conversation history is scoped to the current session, so
// switching sessions gives the AI a clean slate for follow-up resolution.
// Goals/tasks/completion data stays global -- those are real facts about
// your one set of goals, not per-conversation.
async function buildContext(sessionId) {
  const [recentMessages, recentReplies, goals, pendingTasks, completedToday, capacity] =
    await Promise.all([
      Message.find({ sessionId }).sort({ createdAt: -1 }).limit(6),
      Notification.find({ sessionId, type: { $in: ['assistant_reply', 'clarification'] } })
        .sort({ createdAt: -1 })
        .limit(6),
      Goal.find({ status: 'active' }),
      Task.find({ status: 'pending' }),
      Task.find({ status: 'done', updatedAt: { $gte: startOfToday() } }),
      Capacity.findOne({ date: new Date().toISOString().slice(0, 10) }),
    ]);

  const transcript = [
    ...recentMessages.map((m) => ({ ts: m.createdAt, line: `User: ${m.rawText}` })),
    ...recentReplies.map((n) => ({ ts: n.createdAt, line: `Assistant: ${n.title}` })),
  ]
    .sort((a, b) => new Date(a.ts) - new Date(b.ts))
    .map((x) => x.line)
    .join('\n');

  const goalsById = new Map(goals.map((g) => [String(g._id), g]));
  const top = getTopTask(pendingTasks, goalsById, capacity ? capacity.hours : null);

  const goalsSummary = goals.length
    ? goals.map((g) => `- ${g.title} (${g.weight} priority)`).join('\n')
    : '(no active goals)';

  const tasksSummary = pendingTasks.length
    ? pendingTasks
        .map((t) => {
          const goal = t.goalId ? goalsById.get(String(t.goalId)) : null;
          return `- ${t.title}${goal ? ` [goal: ${goal.title}]` : ' [standalone]'}`;
        })
        .join('\n')
    : '(no pending tasks)';

  return {
    transcript: transcript || '(no prior conversation)',
    goalsSummary,
    tasksSummary,
    topTaskTitle: top ? top.title : "(none — nothing pending, or nothing fits today's capacity)",
    completedTodayCount: completedToday.length,
    completedTodayTitles: completedToday.map((t) => t.title),
    pendingTasks,
    currentTime: new Date().toLocaleString('en-US', {
      timeZone: env.timezone,
      dateStyle: 'full',
      timeStyle: 'short',
    }),
  };
}

function findTaskByTitle(pendingTasks, taskTitle) {
  if (!taskTitle) return null;
  const normalized = taskTitle.trim().toLowerCase();
  return pendingTasks.find((t) => t.title.trim().toLowerCase() === normalized) || null;
}

async function handleIncomingMessage({ rawText, sessionId }) {
  const context = await buildContext(sessionId);
  const classification = await classifyMessage(rawText, context);

  const logged = await Message.create({
    sessionId,
    channel: 'web',
    rawText,
    intent: classification.intent,
    confidence: classification.confidence,
  });

  if (needsClarification(classification)) {
    await sendClarification(classification.reply, sessionId);
    return { status: 'clarification_requested', reply: classification.reply, message: logged };
  }

  let reply = classification.reply;

  switch (classification.intent) {
    case 'status_update': {
      const task = findTaskByTitle(context.pendingTasks, classification.taskTitle);
      if (task) {
        task.status = 'done';
        await task.save();
        if (task.goalId) {
          await Goal.findByIdAndUpdate(task.goalId, { lastTouchedAt: new Date() });
        }
      } else {
        reply = "I couldn't find a matching pending task — which one do you mean?";
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      break;
    }

    case 'reschedule': {
      const task = findTaskByTitle(context.pendingTasks, classification.taskTitle);
      if (task) {
        task.rescheduleCount += 1;
        await task.save();
      } else {
        reply = "I couldn't find a matching pending task to reschedule — which one do you mean?";
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      break;
    }

    case 'new_thought': {
      if (!classification.extractedTitle) {
        // The AI's own reply already asks what the task/goal actually is --
        // don't create anything from a raw meta-request like "create a task for me".
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      const { impact, effort } = await estimateImpactAndEffort(classification.extractedTitle, null);
      await Task.create({ title: classification.extractedTitle, impact, effort });
      break;
    }

    case 'interruption': {
      if (!classification.extractedTitle) {
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      const { impact, effort } = await estimateImpactAndEffort(classification.extractedTitle, null);
      await Task.create({
        title: classification.extractedTitle,
        impact,
        effort,
        deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
      break;
    }

    case 'question':
      break;

    default:
      break;
  }

  await sendAssistantReply(reply, classification.intent, sessionId);

  return { status: 'processed', intent: classification.intent, reply, message: logged };
}

exports.handleIncomingMessage = handleIncomingMessage;

exports.listMessages = async (req, res, next) => {
  try {
    const { sessionId } = req.query;
    const filter = sessionId ? { sessionId } : {};
    const messages = await Message.find(filter).sort({ createdAt: 1 }).limit(500);
    res.json(messages);
  } catch (err) {
    next(err);
  }
};

exports.receiveMessage = async (req, res, next) => {
  try {
    const { text, sessionId } = req.body;
    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });
    const result = await handleIncomingMessage({ rawText: text, sessionId });
    res.json(result);
  } catch (err) {
    next(err);
  }
};
