const mongoose = require('mongoose');
const Note = require('../models/Note');

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// A note with content but no title gets its first line as the title, so a
// quick "just paste something" note is never rejected.
function deriveTitle(title, content) {
  const t = (title || '').trim();
  if (t) return t;
  const firstLine = (content || '').trim().split('\n')[0].trim();
  return firstLine.slice(0, 80);
}

exports.createNote = async (req, res, next) => {
  try {
    const { title, content, pinned, category } = req.body;
    const allowedCategories = ['business', 'personal', 'ideas', 'finance', 'general'];
    const noteCategory = category || 'general';
    if (!allowedCategories.includes(noteCategory)) return res.status(400).json({ error: 'Choose a valid note folder.' });
    const finalTitle = deriveTitle(title, content);
    if (!finalTitle) return res.status(400).json({ error: 'title or content is required' });
    const note = await Note.create({ title: finalTitle, content: content || '', pinned: !!pinned, category: noteCategory });
    res.status(201).json(note);
  } catch (err) {
    next(err);
  }
};

// ?q= searches title and content (case-insensitive). Pinned first, then
// most recently edited.
exports.listNotes = async (req, res, next) => {
  try {
    const { q } = req.query;
    const filter = q
      ? { $or: [{ title: new RegExp(escapeRegex(q), 'i') }, { content: new RegExp(escapeRegex(q), 'i') }] }
      : {};
    const notes = await Note.find(filter).sort({ pinned: -1, updatedAt: -1 });
    res.json(notes);
  } catch (err) {
    next(err);
  }
};

exports.getNote = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Note not found' });
    const note = await Note.findById(req.params.id);
    if (!note) return res.status(404).json({ error: 'Note not found' });
    res.json(note);
  } catch (err) {
    next(err);
  }
};

exports.updateNote = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Note not found' });
    const update = {};
    if (req.body.title !== undefined) {
      const title = String(req.body.title).trim();
      if (!title) return res.status(400).json({ error: 'title cannot be empty' });
      update.title = title;
    }
    if (req.body.content !== undefined) update.content = String(req.body.content);
    if (req.body.pinned !== undefined) update.pinned = !!req.body.pinned;
    if (req.body.category !== undefined) {
      const allowedCategories = ['business', 'personal', 'ideas', 'finance', 'general'];
      if (!allowedCategories.includes(req.body.category)) return res.status(400).json({ error: 'Choose a valid note folder.' });
      update.category = req.body.category;
    }

    const note = await Note.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!note) return res.status(404).json({ error: 'Note not found' });
    res.json(note);
  } catch (err) {
    next(err);
  }
};

exports.deleteNote = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Note not found' });
    const note = await Note.findByIdAndDelete(req.params.id);
    if (!note) return res.status(404).json({ error: 'Note not found' });
    res.json({ status: 'deleted' });
  } catch (err) {
    next(err);
  }
};
