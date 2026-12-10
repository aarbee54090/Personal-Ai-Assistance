const mongoose = require('mongoose');

// Free-form notes -- created manually from the Notes page or through chat
// ("note that the wifi password is ..."). Deliberately not linked to tasks
// or the planner: a note is reference material, not work to schedule.
const noteSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    content: { type: String, default: '' },
    category: { type: String, enum: ['business', 'personal', 'ideas', 'finance', 'general'], default: 'general', index: true },
    pinned: { type: Boolean, default: false },
    source: { type: String, enum: ['manual', 'chat'], default: 'manual' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Note', noteSchema);
