const Message = require('../models/Message');
const Notification = require('../models/Notification');
const Goal = require('../models/Goal');
const Task = require('../models/Task');
const Capacity = require('../models/Capacity');
const Note = require('../models/Note');
const Transaction = require('../models/Transaction');
const { currentMonth, monthSummary } = require('../services/financeService');
const { buildNewsBriefing } = require('../services/news/newsDigest');
const { CATEGORY_KEYS: NEWS_CATEGORIES } = require('../services/news/taxonomy');
const { classifyMessage, needsClarification } = require('../services/classifierService');
const { sendClarification, sendAssistantReply } = require('../services/notificationService');
const { estimateImpactAndEffort } = require('../services/aiEstimationService');
const { getTopTask } = require('../services/priorityEngine');
const { extractCommitmentTime, CONFIDENCE_THRESHOLD: TIME_CONFIDENCE_THRESHOLD } = require('../services/timeExtractor');
const { generateTodaysInstances, WEEKDAY_NAMES } = require('../services/recurrenceService');
const patternObserver = require('../services/patternObserver');
const scheduleService = require('../services/planner/scheduleService');
const rescheduler = require('../services/planner/rescheduler');
const { todayDateString, shiftDateString } = require('../utils/today');
const { normalizeWorkspace, workspaceFilter, WORKSPACE_LABELS } = require('../utils/workspace');
const taskLinks = require('../services/gts/taskLinks');
const { getProfile, profileSummary } = require('../services/gts/businessContext');
const { buildGtsSnapshot, snapshotSummary } = require('../services/gts/snapshot');
const env = require('../config/env');

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

// Deletion is destructive, so confirmation is a deterministic code check --
// NOT another LLM classification -- against a one-shot pending state per
// session. In-memory is fine for a single-instance personal app: worst case
// on a restart is the pending prompt is lost and "yes" falls through to
// normal classification instead of deleting anything, which is the safe
// failure direction. Always cleared on the very next message for that
// session, whatever it turns out to be. `kind` is 'task', 'note' or
// 'transaction' -- the same confirm step guards every chat delete.
const pendingDeletes = new Map();
const CONFIRM_PATTERN = /^(yes|yeah|yep|yup|confirm|confirmed|do it|delete it|sure|go ahead|ok|okay)\.?!?$/i;
const DELETE_INTENT_BY_KIND = { task: 'delete_task', note: 'note', transaction: 'finance' };

async function executeDelete(pending, sessionId) {
  const intent = DELETE_INTENT_BY_KIND[pending.kind];
  const logged = await Message.create({
    sessionId,
    channel: 'web',
    rawText: '(confirmed delete)',
    intent,
    confidence: 1,
  });

  let reply;
  if (pending.kind === 'note') {
    await Note.deleteOne({ _id: pending.noteId });
    reply = `Deleted the note "${pending.title}".`;
  } else if (pending.kind === 'transaction') {
    await Transaction.deleteOne({ _id: pending.transactionId });
    reply = `Deleted the record: ${pending.label}.`;
  } else if (pending.scope === 'single') {
    const task = await Task.findByIdAndDelete(pending.taskId);
    if (task) await taskLinks.onTasksRemoved([task]);
    reply = `Deleted "${pending.title}".`;
  } else {
    // Scoped to the workspace the prompt was shown in -- "delete all my
    // tasks" while looking at GTS must never take personal tasks with it.
    const filter = { status: 'pending', ...workspaceFilter(pending.workspace) };
    const doomed = await Task.find(filter, 'leadId');
    const result = await Task.deleteMany(filter);
    await taskLinks.onTasksRemoved(doomed);
    reply = `Deleted ${result.deletedCount} pending ${WORKSPACE_LABELS[pending.workspace]} task${result.deletedCount === 1 ? '' : 's'}.`;
  }
  if (pending.kind === 'task') await scheduleService.recalculateForToday();
  await sendAssistantReply(reply, intent, sessionId);

  return { status: 'processed', intent, reply, message: logged };
}

function fmtMoney(amount) {
  return `Rs ${Number(amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function describeTransaction(t) {
  return `${t.type} ${fmtMoney(t.amount)} · ${t.category}${t.description ? ` (${t.description})` : ''} on ${t.date}`;
}

const RECENT_TRANSACTIONS_IN_CONTEXT = 15;
const NOTES_IN_CONTEXT = 50;
const NOTE_PREVIEW_CHARS = 200;

// Recent conversation history is scoped to the current session, so
// switching sessions gives the AI a clean slate for follow-up resolution.
// Goals/tasks/completion data is scoped to the current workspace (not the
// session) -- so title matching for done/reschedule/delete can only ever
// touch a task you can see in that workspace. Notes and money stay global.
async function buildContext(sessionId, workspace) {
  const inWorkspace = workspaceFilter(workspace);
  const [recentMessages, recentReplies, goals, pendingTasks, completedToday, capacity, notes, recentTransactions, financeMonth] =
    await Promise.all([
      Message.find({ sessionId }).sort({ createdAt: -1 }).limit(6),
      Notification.find({ sessionId, type: { $in: ['assistant_reply', 'clarification'] } })
        .sort({ createdAt: -1 })
        .limit(6),
      Goal.find({ status: 'active', ...inWorkspace }),
      Task.find({ status: 'pending', ...inWorkspace }),
      Task.find({ status: 'done', updatedAt: { $gte: startOfToday() }, ...inWorkspace }),
      Capacity.findOne({ date: todayDateString() }),
      Note.find().sort({ pinned: -1, updatedAt: -1 }).limit(NOTES_IN_CONTEXT),
      Transaction.find().sort({ date: -1, createdAt: -1 }).limit(RECENT_TRANSACTIONS_IN_CONTEXT),
      monthSummary(currentMonth()),
    ]);

  // GTS gets the business brain: profile + where sales/content/SEO stand.
  let businessSummary = null;
  if (workspace === 'gts') {
    const [profile, snapshot] = await Promise.all([getProfile(), buildGtsSnapshot()]);
    businessSummary = `${profileSummary(profile)}\n${snapshotSummary(snapshot)}`;
  }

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

  const notesSummary = notes.length
    ? notes
        .map((n) => {
          const preview = n.content.replace(/\s+/g, ' ').trim();
          const clipped = preview.length > NOTE_PREVIEW_CHARS ? `${preview.slice(0, NOTE_PREVIEW_CHARS)}…` : preview;
          return `- "${n.title}": ${clipped || '(empty)'}`;
        })
        .join('\n')
    : '(no notes)';

  // Numbered so the classifier can point at a record ("#2") and code maps
  // the number back to a real id -- the LLM never handles ids directly.
  const transactionsSummary = recentTransactions.length
    ? recentTransactions.map((t, i) => `#${i + 1} ${describeTransaction(t)}`).join('\n')
    : '(no money records)';

  return {
    workspace,
    workspaceLabel: WORKSPACE_LABELS[workspace],
    businessSummary,
    transcript: transcript || '(no prior conversation)',
    goalsSummary,
    tasksSummary,
    topTaskTitle: top ? top.title : "(none — nothing pending, or nothing fits today's capacity)",
    completedTodayCount: completedToday.length,
    completedTodayTitles: completedToday.map((t) => t.title),
    pendingTasks,
    notes,
    notesSummary,
    recentTransactions,
    transactionsSummary,
    financeMonth,
    currentTime: new Date().toLocaleString('en-US', {
      timeZone: env.timezone,
      dateStyle: 'full',
      timeStyle: 'short',
    }),
  };
}

// Exact (case-insensitive) title match against tasks or notes.
function findByTitle(items, title) {
  if (!title) return null;
  const normalized = title.trim().toLowerCase();
  return items.find((t) => t.title.trim().toLowerCase() === normalized) || null;
}

// Each handler returns { reply, clarify }: clarify=true means nothing was
// changed yet and the reply is a question (or a delete confirmation prompt).

async function handleNoteIntent(classification, context, sessionId) {
  const action = classification.noteAction;
  const content = (classification.noteContent || '').trim();

  if (action === 'create') {
    const title = (classification.noteTitle || '').trim() || content.split('\n')[0].slice(0, 80);
    if (!title) return { clarify: true, reply: 'What should the note say?' };
    const note = await Note.create({ title, content, source: 'chat' });
    return { clarify: false, reply: `Saved a note "${note.title}".` };
  }

  if (!['append', 'replace', 'delete'].includes(action)) {
    return { clarify: true, reply: 'Do you want to save a new note, change an existing one, or delete one?' };
  }

  // Same rule as tasks: the classifier must copy an exact existing title,
  // otherwise we ask rather than touch the wrong note.
  const note = findByTitle(context.notes, classification.noteTitle);
  if (!note) return { clarify: true, reply: "I couldn't find a matching note — which one do you mean?" };

  if (action === 'delete') {
    pendingDeletes.set(sessionId, { kind: 'note', noteId: note._id, title: note.title });
    return { clarify: true, reply: `Delete the note "${note.title}"? This can't be undone. Reply yes to confirm.` };
  }

  if (!content) {
    return {
      clarify: true,
      reply: action === 'append' ? `What should I add to "${note.title}"?` : `What should "${note.title}" say now?`,
    };
  }
  note.content = action === 'append' && note.content.trim() ? `${note.content.trimEnd()}\n${content}` : content;
  await note.save();
  return { clarify: false, reply: action === 'append' ? `Added to "${note.title}".` : `Updated "${note.title}".` };
}

function parseAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null;
}

function parseDaysAgo(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 366 ? n : null;
}

function cleanCategory(value) {
  const c = String(value || '').trim().toLowerCase().slice(0, 30);
  return c || 'other';
}

const MAX_LISTED_MATCHES = 5;

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Lets chat reach records older than the numbered recent list: the
// classifier passes whatever details the user mentioned, and this is plain
// DB matching. Criteria are relaxed one at a time (the day first, since
// "last Tuesday" is the detail the classifier is most likely to get wrong);
// the confirmation prompt always shows the actual record, so a loose match
// can't delete the wrong thing without the user seeing it first.
async function findTransactionsByDetails(classification) {
  const criteria = [];
  const amount = parseAmount(classification.amount);
  if (amount) criteria.push(['amount', { amount }]);
  if (['income', 'expense'].includes(classification.financeType)) criteria.push(['type', { type: classification.financeType }]);
  if (classification.category) criteria.push(['category', { category: cleanCategory(classification.category) }]);
  const words = String(classification.financeDescription || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  if (words.length) criteria.push(['description', { description: new RegExp(words.map(escapeRegex).join('|'), 'i') }]);
  const daysAgo = parseDaysAgo(classification.daysAgo);
  if (daysAgo !== null) criteria.push(['date', { date: shiftDateString(todayDateString(), -daysAgo) }]);

  const identifying = (keys) => keys.some((k) => ['amount', 'description', 'category'].includes(k));
  for (const drop of [null, 'date', 'description', 'category']) {
    const active = criteria.filter(([key]) => key !== drop);
    if (drop && active.length === criteria.length) continue; // nothing to relax
    if (!identifying(active.map(([key]) => key))) break;
    const filter = Object.assign({}, ...active.map(([, f]) => f));
    const found = await Transaction.find(filter).sort({ date: -1, createdAt: -1 }).limit(MAX_LISTED_MATCHES + 1);
    if (found.length) return found;
  }
  return [];
}

async function handleFinanceIntent(classification, context, sessionId) {
  const action = classification.financeAction;

  if (action === 'create') {
    const amount = parseAmount(classification.amount);
    if (!amount) return { clarify: true, reply: 'How much was it?' };
    if (!['income', 'expense'].includes(classification.financeType)) {
      return { clarify: true, reply: `Was that ${fmtMoney(amount)} money coming in (income) or going out (expense)?` };
    }
    const daysAgo = parseDaysAgo(classification.daysAgo) || 0;
    const transaction = await Transaction.create({
      type: classification.financeType,
      amount,
      category: cleanCategory(classification.category),
      description: (classification.financeDescription || '').trim(),
      date: shiftDateString(todayDateString(), -daysAgo),
      source: 'chat',
    });
    return { clarify: false, reply: `Logged ${describeTransaction(transaction)}.` };
  }

  if (!['update', 'delete'].includes(action)) {
    return { clarify: true, reply: 'Do you want to log a new record, correct one, or delete one?' };
  }

  // The classifier only sees records as "#1..#15"; map the number back to
  // the real document here so it never has to produce an id.
  const ref = Number(classification.transactionRef);
  let transaction = Number.isInteger(ref) && ref >= 1 ? context.recentTransactions[ref - 1] : null;

  if (!transaction && action === 'delete') {
    const matches = await findTransactionsByDetails(classification);
    if (matches.length === 1) {
      transaction = matches[0];
    } else if (matches.length > 1) {
      const list = matches.slice(0, MAX_LISTED_MATCHES).map(describeTransaction).join('; ');
      return {
        clarify: true,
        reply: `I found ${matches.length > MAX_LISTED_MATCHES ? 'several' : matches.length} matching records: ${list}. Which one — can you give the date or exact amount?`,
      };
    }
  }
  if (!transaction) {
    return { clarify: true, reply: "I couldn't tell which record you mean — what was the amount or date?" };
  }

  if (action === 'delete') {
    const label = describeTransaction(transaction);
    pendingDeletes.set(sessionId, { kind: 'transaction', transactionId: transaction._id, label });
    return { clarify: true, reply: `Delete ${label}? This can't be undone. Reply yes to confirm.` };
  }

  const before = describeTransaction(transaction);
  let changed = false;
  const amount = parseAmount(classification.amount);
  if (amount) { transaction.amount = amount; changed = true; }
  if (['income', 'expense'].includes(classification.financeType)) { transaction.type = classification.financeType; changed = true; }
  if (classification.category) { transaction.category = cleanCategory(classification.category); changed = true; }
  if (classification.financeDescription) { transaction.description = classification.financeDescription.trim(); changed = true; }
  const daysAgo = parseDaysAgo(classification.daysAgo);
  if (daysAgo !== null) {
    const date = shiftDateString(todayDateString(), -daysAgo);
    if (date !== transaction.date) { transaction.date = date; changed = true; }
  }
  if (!changed) return { clarify: true, reply: 'What should I change about that record?' };

  await transaction.save();
  return { clarify: false, reply: `Updated: ${before} → ${describeTransaction(transaction)}.` };
}

// Shows just the time for today, "tomorrow HH:mm" for the next day, or
// "date time" further out -- a bare time on a commitment for tomorrow would
// otherwise read as if it were today.
function fmtDateTime(date) {
  const d = new Date(date);
  const dStr = d.toLocaleDateString('en-CA', { timeZone: env.timezone });
  const time = d.toLocaleTimeString('en-US', { timeZone: env.timezone, hour: '2-digit', minute: '2-digit', hour12: false });

  const today = new Date();
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);
  const todayStr = today.toLocaleDateString('en-CA', { timeZone: env.timezone });
  const tomorrowStr = tomorrow.toLocaleDateString('en-CA', { timeZone: env.timezone });

  if (dStr === todayStr) return time;
  if (dStr === tomorrowStr) return `tomorrow ${time}`;
  return `${dStr} ${time}`;
}

function buildPlanDayReply(schedule) {
  if (!schedule.blocks.length) {
    if (!schedule.availableWindows.length) {
      return "You haven't set today's hours yet — set your capacity first, then ask me to plan your day.";
    }
    if (schedule.unscheduled.length) {
      return `Nothing fit in today's hours — ${schedule.unscheduled.length} pending task${schedule.unscheduled.length === 1 ? '' : 's'} didn't make the cut. Check the Today view for why.`;
    }
    return "Your day is clear — nothing pending to schedule.";
  }
  const lines = schedule.blocks.map((b) => `${fmtDateTime(b.start)}–${fmtDateTime(b.end)} ${b.title || '(untitled)'}`);
  return `Here's today:\n${lines.join('\n')}`;
}

function buildFixedCommitmentReply(title, start, end, diff, conflicts) {
  const parts = [`Added "${title}" at ${fmtDateTime(start)}–${fmtDateTime(end)}.`];

  if (diff.moved.length) {
    const moves = diff.moved.map((m) => `${m.title || 'a task'} to ${fmtDateTime(m.to.start)}–${fmtDateTime(m.to.end)}`);
    parts.push(`I moved ${moves.join(', ')}.`);
  }
  if (diff.droppedFromSchedule.length) {
    const dropped = diff.droppedFromSchedule.map((m) => m.title || 'a task');
    parts.push(`${dropped.join(', ')} no longer fits today and got bumped.`);
  }
  if (conflicts.length) {
    const conflictLines = conflicts
      .map((c) => `"${title}" ${fmtDateTime(start)}–${fmtDateTime(end)} overlaps "${c.title}" ${fmtDateTime(c.start)}–${fmtDateTime(c.end)}`)
      .join('; ');
    parts.push(`⚠️ Conflict: ${conflictLines}. I added it anyway — let me know how you'd like to resolve it.`);
  }

  return parts.join(' ');
}

async function handleIncomingMessage({ rawText, sessionId, workspace: rawWorkspace }) {
  const workspace = normalizeWorkspace(rawWorkspace);
  const pending = pendingDeletes.get(sessionId);
  if (pending) {
    pendingDeletes.delete(sessionId); // one-shot: always cleared, confirmed or not
    if (CONFIRM_PATTERN.test(rawText.trim())) {
      return executeDelete(pending, sessionId);
    }
    // Not a recognized confirmation -- treat the delete as cancelled and
    // fall through to classify this message normally (they may have changed
    // their mind, or just moved on to something else entirely).
  }

  const context = await buildContext(sessionId, workspace);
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
      const task = findByTitle(context.pendingTasks, classification.taskTitle);
      if (task) {
        task.status = 'done';
        await task.save();
        if (task.goalId) {
          await Goal.findByIdAndUpdate(task.goalId, { lastTouchedAt: new Date() });
        }
        await taskLinks.onTaskStatusChanged(task);
        await patternObserver.recordCompletion(task);
        await scheduleService.recalculateForToday();
      } else {
        reply = "I couldn't find a matching pending task — which one do you mean?";
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      break;
    }

    case 'reschedule': {
      const task = findByTitle(context.pendingTasks, classification.taskTitle);
      if (task) {
        task.rescheduleCount += 1;
        await task.save();
        const goal = task.goalId ? await Goal.findById(task.goalId) : null;
        await patternObserver.checkRescheduleThreshold(task, goal);
        await scheduleService.recalculateForToday();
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
      const { impact, effortMinutes } = await estimateImpactAndEffort(classification.extractedTitle, null);
      await Task.create({ title: classification.extractedTitle, workspace, impact, effortMinutes });
      break;
    }

    case 'interruption': {
      if (!classification.extractedTitle) {
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      const { impact, effortMinutes } = await estimateImpactAndEffort(classification.extractedTitle, null);
      await Task.create({
        title: classification.extractedTitle,
        workspace,
        impact,
        effortMinutes,
        deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
      break;
    }

    case 'fixed_commitment': {
      if (!classification.extractedTitle) {
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }

      const { start, end, confidence } = await extractCommitmentTime(rawText);

      if (!start || confidence < TIME_CONFIDENCE_THRESHOLD) {
        reply = 'What time is this, exactly?';
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      if (!end) {
        reply = `Got it — ${classification.extractedTitle} at ${fmtDateTime(start)}. How long is it?`;
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      if (!(end > start)) {
        reply = "That end time is before the start — can you double check?";
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }

      const { diff, conflicts } = await rescheduler.insertFixedCommitment({
        title: classification.extractedTitle,
        start,
        end,
        workspace,
      });
      reply = buildFixedCommitmentReply(classification.extractedTitle, start, end, diff, conflicts);
      break;
    }

    case 'recurring_task': {
      if (!classification.extractedTitle) {
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      if (!classification.recurrenceFrequency) {
        reply = 'How often should this repeat — every day, or specific days of the week?';
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }

      // Guard against the LLM returning garbage day names -- only real
      // weekday strings survive, everything else is silently dropped.
      const days =
        classification.recurrenceFrequency === 'weekly'
          ? classification.recurrenceDays
              .map((d) => String(d).trim().toLowerCase())
              .filter((d) => WEEKDAY_NAMES.includes(d))
          : [];

      if (classification.recurrenceFrequency === 'weekly' && !days.length) {
        reply = 'Which days of the week?';
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }

      const { impact, effortMinutes } = await estimateImpactAndEffort(classification.extractedTitle, null);
      await Task.create({
        title: classification.extractedTitle,
        workspace,
        status: 'template',
        impact,
        effortMinutes,
        recurrence: { enabled: true, frequency: classification.recurrenceFrequency, days },
      });

      // Don't make the user wait until tomorrow if today already qualifies.
      await generateTodaysInstances();
      await scheduleService.recalculateForToday();

      const schedule = classification.recurrenceFrequency === 'daily' ? 'every day' : days.join(', ');
      reply = `Added "${classification.extractedTitle}" as a recurring task (${schedule}).`;
      break;
    }

    case 'delete_task': {
      if (classification.deleteScope === 'single') {
        const task = findByTitle(context.pendingTasks, classification.taskTitle);
        if (!task) {
          reply = "I couldn't find a matching pending task — which one do you mean?";
          await sendClarification(reply, sessionId);
          return { status: 'clarification_requested', reply, message: logged };
        }
        pendingDeletes.set(sessionId, { kind: 'task', scope: 'single', taskId: task._id, title: task.title });
        reply = `Delete "${task.title}"? This can't be undone. Reply yes to confirm.`;
      } else if (classification.deleteScope === 'all') {
        const count = context.pendingTasks.length;
        if (count === 0) {
          reply = `You don't have any pending ${context.workspaceLabel} tasks to delete.`;
          break;
        }
        pendingDeletes.set(sessionId, { kind: 'task', scope: 'all', workspace });
        reply = `Delete all ${count} pending ${context.workspaceLabel} task${count === 1 ? '' : 's'}? This can't be undone. Reply yes to confirm.`;
      } else {
        reply = 'Delete which task — or all of them?';
      }
      await sendClarification(reply, sessionId);
      return { status: 'clarification_requested', reply, message: logged };
    }

    case 'plan_day': {
      const schedule = await scheduleService.recalculateForToday();
      const withTitles = await scheduleService.withTaskTitles(schedule);
      reply = buildPlanDayReply(withTitles);
      break;
    }

    case 'note':
    case 'finance': {
      const handler = classification.intent === 'note' ? handleNoteIntent : handleFinanceIntent;
      const result = await handler(classification, context, sessionId);
      reply = result.reply;
      if (result.clarify) {
        await sendClarification(reply, sessionId);
        return { status: 'clarification_requested', reply, message: logged };
      }
      break;
    }

    case 'news': {
      // The classifier only picks category/count; the stories come straight
      // from the Intelligence feed, so it can never invent a headline.
      const category = NEWS_CATEGORIES.includes(classification.newsCategory) ? classification.newsCategory : null;
      reply = await buildNewsBriefing({ category, count: classification.newsCount });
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
    const { text, sessionId, workspace } = req.body;
    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });
    const result = await handleIncomingMessage({ rawText: text, sessionId, workspace });
    res.json(result);
  } catch (err) {
    next(err);
  }
};
