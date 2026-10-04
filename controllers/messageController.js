const Message = require('../models/Message');
const Notification = require('../models/Notification');
const Task = require('../models/Task');
const Note = require('../models/Note');
const Transaction = require('../models/Transaction');
const { currentMonth, monthSummary } = require('../services/financeService');
const { buildNewsBriefing } = require('../services/news/newsDigest');
const { CATEGORY_KEYS: NEWS_CATEGORIES } = require('../services/news/taxonomy');
const { classifyMessage, needsClarification } = require('../services/classifierService');
const { sendClarification, sendAssistantReply } = require('../services/notificationService');
const taskService = require('../services/tasks/taskService');
const schedule = require('../services/tasks/schedule');
const { fmtDuration } = require('../utils/messageTemplates');
const { todayDateString, shiftDateString } = require('../utils/today');
const { getProfile, profileSummary } = require('../services/gts/businessContext');
const { buildGtsSnapshot, snapshotSummary } = require('../services/gts/snapshot');
const env = require('../config/env');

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
    const task = await Task.findById(pending.taskId);
    if (task) await taskService.deleteTask(task);
    reply = `Deleted "${pending.title}".`;
  } else {
    // Only the tasks counted in the prompt, never ones added since.
    const doomed = await Task.find({ _id: { $in: pending.taskIds }, status: 'pending' });
    for (const task of doomed) await taskService.deleteTask(task);
    reply = `Deleted ${doomed.length} open task${doomed.length === 1 ? '' : 's'}.`;
  }
  await sendAssistantReply(reply, intent, sessionId);

  return { status: 'processed', intent, reply, message: logged };
}

// "12:34" / "1:05:09" -- a paused timer's exact clock.
function fmtClock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function fmtMoney(amount) {
  return `Rs ${Number(amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function describeTransaction(t) {
  return `${t.type} ${fmtMoney(t.amount)} · ${t.category}${t.description ? ` (${t.description})` : ''} on ${t.date}`;
}

const RECENT_TRANSACTIONS_IN_CONTEXT = 15;
const NOTES_IN_CONTEXT = 50;
// Notes go to the AI in full, the ones the message is about first, until
// this many characters; the rest go as a short preview marked as one. The
// most relevant note gets up to NOTE_MAX_SINGLE_CHARS on its own. Reading a
// note out ("read my introduction note") doesn't depend on this at all: the
// AI only names the note and its text comes straight from the database.
const NOTE_FULL_TEXT_BUDGET = 8000;
const NOTE_MAX_SINGLE_CHARS = 12000;
const NOTE_PREVIEW_CHARS = 160;
// Words that say nothing about which note is meant.
const NOTE_QUERY_STOPWORDS = new Set([
  'the', 'and', 'for', 'you', 'your', 'can', 'could', 'would', 'please', 'read', 'reading', 'show', 'tell', 'what',
  'whats', 'does', 'did', 'say', 'says', 'said', 'full', 'whole', 'entire', 'all', 'note', 'notes', 'about', 'with',
  'this', 'that', 'from', 'out', 'loud', 'mine', 'have', 'has', 'written', 'wrote', 'yes', 'why', 'not', 'cant',
  'sairaa', 'saira', 'hello',
]);

// "daily, every day" / "daily, mon, wed" / "daily, on 2026-10-03" /
// "weekly, free time" / "weekly, every week".
function describeSchedule(task) {
  if (task.kind === 'weekly') return task.repeat === 'weekly' ? 'weekly, every week' : 'weekly, free time';
  if (task.repeat === 'everyday') return 'daily, every day';
  if (task.repeat === 'weekdays') return `daily, ${task.days.map((d) => d.slice(0, 3)).join(', ')}`;
  return `daily, on ${task.date}`;
}

function taskLine(task, today, now) {
  const flags = [describeSchedule(task)];
  const missed = schedule.missedDays(task, today);
  if (missed) flags.push(`missed ${missed} day${missed === 1 ? '' : 's'}`);
  if (task.timerStartedAt) flags.push('timer running now');
  if (schedule.isPaused(task, now)) flags.push(`timer paused at ${fmtClock(task.sessionSeconds)}`);
  if (schedule.isRepeating(task) && schedule.doneOn(task, today)) flags.push('done today');
  if (schedule.isRepeating(task) && schedule.doneThisWeek(task, today)) flags.push('done this week');
  if (schedule.isPostponed(task, now)) flags.push('postponed');
  return `- ${task.title} (${flags.join('; ')})`;
}

function queryWords(text) {
  const words = String(text || '').toLowerCase().normalize('NFKD').replace(/'/g, '').match(/[\p{L}\p{N}]{3,}/gu) || [];
  return new Set(words.filter((w) => !NOTE_QUERY_STOPWORDS.has(w)));
}

// "intro" finds "introduction"; "jerseys" finds "jersey".
function hasWord(set, word) {
  if (set.has(word)) return true;
  if (word.length < 4) return false;
  for (const w of set) if (w.length >= 4 && (w.startsWith(word) || word.startsWith(w))) return true;
  return false;
}

// How clearly the message (or, more weakly, the conversation just before
// it -- "yes, read the full note") points at this note.
function noteRelevance(note, words, recentWords) {
  const title = queryWords(note.title);
  const content = queryWords(note.content);
  let score = 0;
  for (const w of words) score += hasWord(title, w) ? 6 : hasWord(content, w) ? 1 : 0;
  for (const w of recentWords) score += hasWord(title, w) ? 2 : 0;
  return score;
}

function summarizeNotes(notes, rawText, recentTexts) {
  if (!notes.length) return '(no notes)';
  const words = queryWords(rawText);
  const recentWords = queryWords(recentTexts.join(' '));
  const ranked = notes
    .map((note, i) => ({ note, i, score: noteRelevance(note, words, recentWords) }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  let budget = NOTE_FULL_TEXT_BUDGET;
  return ranked
    .map(({ note, score }, rank) => {
      const text = note.content.trim();
      if (!text) return `- "${note.title}": (empty)`;
      const allowance = rank === 0 && score > 0 ? Math.max(budget, NOTE_MAX_SINGLE_CHARS) : budget;
      if (text.length <= allowance) {
        budget = Math.max(0, budget - text.length);
        return `- "${note.title}" (full text):\n${text.replace(/^/gm, '    ')}`;
      }
      const flat = text.replace(/\s+/g, ' ');
      return `- "${note.title}" (preview only, ${text.length} characters in full): ${flat.slice(0, NOTE_PREVIEW_CHARS)}…`;
    })
    .join('\n');
}

// Recent conversation history is scoped to the current session, so
// switching sessions gives the AI a clean slate for follow-up resolution.
async function buildContext(sessionId, rawText = '') {
  const now = new Date();
  const today = todayDateString(now);
  const [recentMessages, recentReplies, openTasks, recentlyFinished, summary, notes, recentTransactions, financeMonth, profile, snapshot] =
    await Promise.all([
      Message.find({ sessionId }).sort({ createdAt: -1 }).limit(6),
      Notification.find({ sessionId, type: { $in: ['assistant_reply', 'clarification'] } })
        .sort({ createdAt: -1 })
        .limit(6),
      Task.find({ status: 'pending' }).sort({ createdAt: 1 }),
      Task.find({ status: 'done', completedAt: { $gte: new Date(now.getTime() - 36 * 60 * 60 * 1000) } }),
      taskService.todaySummary(now),
      Note.find().sort({ pinned: -1, updatedAt: -1 }).limit(NOTES_IN_CONTEXT),
      Transaction.find().sort({ date: -1, createdAt: -1 }).limit(RECENT_TRANSACTIONS_IN_CONTEXT),
      monthSummary(currentMonth()),
      getProfile(),
      buildGtsSnapshot(),
    ]);

  const transcript = [
    ...recentMessages.map((m) => ({ ts: m.createdAt, line: `User: ${m.rawText}` })),
    ...recentReplies.map((n) => ({ ts: n.createdAt, line: `Assistant: ${n.title}` })),
  ]
    .sort((a, b) => new Date(a.ts) - new Date(b.ts))
    .map((x) => x.line)
    .join('\n');

  const completedTodayTitles = [
    ...openTasks.filter((t) => schedule.isRepeating(t) && schedule.doneOn(t, today)),
    ...recentlyFinished.filter((t) => schedule.doneOn(t, today)),
  ].map((t) => t.title);

  const tasksSummary = openTasks.length ? openTasks.map((t) => taskLine(t, today, now)).join('\n') : '(no open tasks)';
  const queueSummary = summary.queue.length
    ? summary.queue.map((t, i) => `${i + 1}. ${t.title}${t.kind === 'weekly' ? ' (free time)' : ''}`).join('\n')
    : '(nothing left today)';
  const { stats } = summary;

  const notesSummary = summarizeNotes(
    notes,
    rawText,
    // Newest first: the last few things said, either way.
    [...recentMessages.slice(0, 3).map((m) => m.rawText), ...recentReplies.slice(0, 2).map((n) => n.title)]
  );

  // Numbered so the classifier can point at a record ("#2") and code maps
  // the number back to a real id -- the LLM never handles ids directly.
  const transactionsSummary = recentTransactions.length
    ? recentTransactions.map((t, i) => `#${i + 1} ${describeTransaction(t)}`).join('\n')
    : '(no money records)';

  return {
    businessSummary: `${profileSummary(profile)}\n${snapshotSummary(snapshot)}`,
    transcript: transcript || '(no prior conversation)',
    tasksSummary,
    queueSummary,
    statsSummary: `${stats.dailyDone} of ${stats.dailyTotal} daily tasks done today; ${stats.weeklyLeft} free-time (weekly) task(s) open; ${fmtDuration(stats.trackedSecondsToday)} tracked on the timer today.`,
    completedTodayCount: completedTodayTitles.length,
    completedTodayTitles,
    openTasks,
    notes,
    notesSummary,
    recentTransactions,
    transactionsSummary,
    financeMonth,
    currentTime: now.toLocaleString('en-US', {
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

// For reading a note out, which changes nothing: an exact title, or else
// the one note whose title contains (or is contained in) the name given.
function findNoteToRead(notes, title) {
  const exact = findByTitle(notes, title);
  if (exact || !title) return exact;
  const wanted = title.trim().toLowerCase();
  const loose = notes.filter((n) => {
    const t = n.title.trim().toLowerCase();
    return t.includes(wanted) || wanted.includes(t);
  });
  return loose.length === 1 ? loose[0] : null;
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

  // Read back word for word from the database -- never the AI's own copy,
  // which could be cut short or reworded.
  if (action === 'read') {
    const note = findNoteToRead(context.notes, classification.noteTitle);
    if (!note) return { clarify: true, reply: 'Which note should I read?' };
    const text = note.content.trim();
    return { clarify: false, reply: text ? `Here's your note "${note.title}":\n\n${text}` : `Your note "${note.title}" is empty.` };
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

// status_update: what the classifier says happened to the task. Anything
// else (or nothing) is asked about, never assumed to be "done".
//   in_progress = started working on it -> its timer starts
//   stopped     = stopped/paused working on it -> its timer stops
const TASK_STATUS_UPDATES = ['done', 'skipped', 'in_progress', 'stopped'];
// Code-level safety net: words like these next to an AI "done" mean the AI
// may have misread -- ask instead of marking the task done.
const SKIP_WORDS = /\b(skip|skips|skipped|skipping|didn'?t do|did not do|won'?t do|will not do|not doing|cancel(?:l?ed)?)\b/i;

// "today" / "tomorrow (Wed, Oct 1)" / "Fri, Oct 3" for a YYYY-MM-DD day.
function fmtDay(dateStr, today = todayDateString()) {
  if (dateStr === today) return 'today';
  const label = new Date(`${dateStr}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  return dateStr === shiftDateString(today, 1) ? `tomorrow (${label})` : label;
}

function scheduleLabel(task) {
  if (task.kind === 'weekly') return task.repeat === 'weekly' ? 'a weekly task (comes back every week)' : 'a free-time (weekly) task';
  if (task.repeat === 'everyday') return 'a daily task, every day';
  if (task.repeat === 'weekdays') return `a daily task on ${task.days.map((d) => d[0].toUpperCase() + d.slice(1, 3)).join(', ')}`;
  return `a daily task for ${fmtDay(task.date)}`;
}

function buildPostponeReply(task, day) {
  if (!day) return `Moved "${task.title}" to the back of today's line.`;
  if (task.kind === 'daily' && task.repeat === 'once') return `Moved "${task.title}" to ${fmtDay(day)}.`;
  if (task.kind === 'daily') return `"${task.title}" is off until ${fmtDay(day)} — today still counts as missed.`;
  return `"${task.title}" is off until ${fmtDay(day)}.`;
}

function buildTodayReply(summary) {
  const { queue, stats } = summary;
  const progress = `${stats.dailyDone} of ${stats.dailyTotal} daily task${stats.dailyTotal === 1 ? '' : 's'} done · ${fmtDuration(stats.trackedSecondsToday)} tracked.`;
  if (!queue.length) {
    if (stats.postponed) return `Nothing left right now — ${stats.postponed} task${stats.postponed === 1 ? ' is' : 's are'} postponed. ${progress}`;
    return stats.dailyTotal ? `You're done for today. ${progress}` : "Nothing on today — add a task and I'll line it up.";
  }
  const daily = queue.filter((t) => t.kind === 'daily');
  const weekly = queue.filter((t) => t.kind === 'weekly');
  const lines = daily.map((t, i) => {
    const notes = [];
    if (t.timerStartedAt) notes.push('timer running');
    if (t.paused) notes.push('paused');
    if (t.missedDays) notes.push(`missed ${t.missedDays} day${t.missedDays === 1 ? '' : 's'}`);
    return `${i + 1}. ${t.title}${notes.length ? ` (${notes.join(', ')})` : ''}`;
  });
  if (weekly.length) lines.push(`Free time: ${weekly.map((t) => t.title).join(', ')}`);
  return `Here's today:\n${lines.join('\n')}\n${progress}`;
}

// The AI only counts days (0 = today); code picks the date.
function dayFromOffset(offset, today) {
  const n = offset == null ? 0 : Number(offset);
  if (!Number.isInteger(n) || n < 0 || n > taskService.MAX_DAYS_AHEAD) return null;
  return shiftDateString(today, n);
}

async function handleIncomingMessage({ rawText, sessionId }) {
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

  const context = await buildContext(sessionId, rawText);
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
  const today = todayDateString();
  const clarify = async (question) => {
    await sendClarification(question, sessionId);
    return { status: 'clarification_requested', reply: question, message: logged };
  };

  switch (classification.intent) {
    case 'status_update': {
      const task = findByTitle(context.openTasks, classification.taskTitle);
      if (!task) return clarify("I couldn't find a matching open task — which one do you mean?");
      const taskStatus = TASK_STATUS_UPDATES.includes(classification.taskStatus) ? classification.taskStatus : null;
      if (!taskStatus || (taskStatus === 'done' && SKIP_WORDS.test(rawText))) {
        return clarify(`Just to check — did you finish "${task.title}", or skip it?`);
      }

      if (taskStatus === 'in_progress') {
        const { stopped, resumed } = await taskService.startTimer(task);
        reply = `${resumed ? 'Resumed' : 'Started'} the timer on "${task.title}".${stopped.length ? ` Paused "${stopped[0].title}".` : ''}`;
      } else if (taskStatus === 'stopped') {
        const { log } = await taskService.pauseTimer(task);
        reply = log
          ? `Paused "${task.title}" at ${fmtClock(task.sessionSeconds)} — say "resume ${task.title}" to carry on.`
          : `"${task.title}" doesn't have a timer running.`;
      } else if (taskStatus === 'done') {
        if (schedule.isRepeating(task) && schedule.doneOn(task, today) && !task.timerStartedAt) {
          reply = `"${task.title}" is already done today.`;
        } else {
          const { log } = await taskService.completeTask(task);
          reply = `Done: "${task.title}".${log && log.seconds ? ` ${fmtDuration(log.seconds)} recorded.` : ''}`;
        }
      } else {
        const { day } = await taskService.skipTask(task);
        reply = day ? `Skipped "${task.title}" for today — it comes back tomorrow as missed.` : `Skipped "${task.title}".`;
      }
      break;
    }

    case 'reschedule': {
      const task = findByTitle(context.openTasks, classification.taskTitle);
      if (!task) return clarify("I couldn't find a matching open task to postpone — which one do you mean?");
      // No day given = tomorrow; 0 = later today (the back of today's line).
      const days = classification.rescheduleDays == null ? 1 : Number(classification.rescheduleDays);
      if (!Number.isInteger(days) || days < 0 || days > taskService.MAX_DAYS_AHEAD) {
        return clarify(`Which day should I move "${task.title}" to?`);
      }
      try {
        const { day } = await taskService.postponeTask(task, days === 0 ? 'later' : shiftDateString(today, days));
        reply = buildPostponeReply(task, day);
      } catch (err) {
        if (err.status !== 400) throw err;
        return clarify(err.message);
      }
      break;
    }

    case 'new_thought':
    case 'interruption': {
      if (!classification.extractedTitle) {
        // The AI's own reply already asks what the task actually is -- don't
        // create anything from a raw meta-request like "create a task for me".
        return clarify(reply);
      }
      // Something that just came up is for today, at the front of the line.
      const urgent = classification.intent === 'interruption';
      const kind = urgent || classification.taskKind === 'daily' ? 'daily' : 'weekly';
      const date = urgent ? today : kind === 'daily' ? dayFromOffset(classification.taskDayOffset, today) : today;
      if (!date) return clarify(`Which day is "${classification.extractedTitle}" for?`);
      const task = await taskService.createTask({ title: classification.extractedTitle, kind, repeat: 'once', date });
      if (urgent) {
        task.queuedAt = new Date(0);
        await task.save();
      }
      reply = urgent ? `Added "${task.title}" to the front of today's line.` : `Added "${task.title}" as ${scheduleLabel(task)}.`;
      break;
    }

    case 'recurring_task': {
      if (!classification.extractedTitle) return clarify(reply);
      if (!classification.recurrenceFrequency) {
        return clarify('How often should this repeat — every day, on certain weekdays, or once a week?');
      }
      // Guard against the LLM returning garbage day names -- only real
      // weekday strings survive, everything else is silently dropped.
      const days = classification.recurrenceDays
        .map((d) => String(d).trim().toLowerCase())
        .filter((d) => Task.WEEKDAYS.includes(d));
      let fields;
      if (classification.recurrenceFrequency === 'daily') fields = { kind: 'daily', repeat: 'everyday' };
      else if (days.length) fields = { kind: 'daily', repeat: 'weekdays', days };
      else fields = { kind: 'weekly', repeat: 'weekly' }; // once a week, any day
      const task = await taskService.createTask({ title: classification.extractedTitle, ...fields });
      reply = `Added "${task.title}" as ${scheduleLabel(task)}.`;
      break;
    }

    case 'delete_task': {
      if (classification.deleteScope === 'single') {
        const task = findByTitle(context.openTasks, classification.taskTitle);
        if (!task) return clarify("I couldn't find a matching open task — which one do you mean?");
        pendingDeletes.set(sessionId, { kind: 'task', scope: 'single', taskId: task._id, title: task.title });
        reply = `Delete "${task.title}"? This can't be undone. Reply yes to confirm.`;
      } else if (classification.deleteScope === 'all') {
        const count = context.openTasks.length;
        if (count === 0) {
          reply = "You don't have any open tasks to delete.";
          break;
        }
        pendingDeletes.set(sessionId, { kind: 'task', scope: 'all', taskIds: context.openTasks.map((t) => t._id) });
        reply = `Delete all ${count} open task${count === 1 ? '' : 's'}? This can't be undone. Reply yes to confirm.`;
      } else {
        reply = 'Delete which task — or all of them?';
      }
      return clarify(reply);
    }

    case 'plan_day': {
      reply = buildTodayReply(await taskService.todaySummary());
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
    const { text, sessionId } = req.body;
    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });
    const result = await handleIncomingMessage({ rawText: text, sessionId });
    res.json(result);
  } catch (err) {
    next(err);
  }
};
