const mongoose = require('mongoose');

// Pipeline order matters: analytics treats a lead as having "reached" every
// stage up to the furthest one in its statusHistory. 'lost' sits outside it.
const LEAD_STAGES = ['new', 'contacted', 'replied', 'quoted', 'negotiating', 'won'];
const LEAD_STATUSES = [...LEAD_STAGES, 'lost'];
const OPEN_LEAD_STATUSES = ['new', 'contacted', 'replied', 'quoted', 'negotiating'];
const LEAD_PRIORITIES = ['low', 'medium', 'high'];

const leadSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true }, // team / academy / school / club
    contactPerson: { type: String, default: '' },
    sport: { type: String, default: '' },
    location: { type: String, default: '' },
    website: { type: String, default: '' },
    socialLinks: { type: [String], default: [] },
    phone: { type: String, default: '' },
    email: { type: String, default: '' },
    // 'research' leads came from pasted/fetched pages via services/gts/
    // leadResearch.js and always carry the page they were found on.
    source: { type: String, enum: ['manual', 'research'], default: 'manual' },
    sourceUrl: { type: String, default: '' },
    notes: { type: String, default: '' },
    status: { type: String, enum: LEAD_STATUSES, default: 'new' },
    priority: { type: String, enum: LEAD_PRIORITIES, default: 'medium' },
    dealValue: { type: Number, min: 0, default: null }, // quote / order value
    lastContactedAt: { type: Date, default: null },
    // Mirrors the deadline of this lead's pending follow-up task (the task is
    // the source of truth -- see services/gts/taskLinks.js). null = nothing
    // scheduled.
    nextFollowUpAt: { type: Date, default: null },
    statusHistory: {
      type: [{ status: { type: String, enum: LEAD_STATUSES }, at: { type: Date, default: Date.now } }],
      default: [],
    },
  },
  { timestamps: true }
);

// Every status a lead passes through is recorded, including the first one,
// so the funnel can count "reached quoted" even after it moves on.
leadSchema.pre('save', function recordStatus(next) {
  if (this.isNew || this.isModified('status')) this.statusHistory.push({ status: this.status, at: new Date() });
  next();
});

module.exports = mongoose.model('Lead', leadSchema);
module.exports.LEAD_STAGES = LEAD_STAGES;
module.exports.LEAD_STATUSES = LEAD_STATUSES;
module.exports.OPEN_LEAD_STATUSES = OPEN_LEAD_STATUSES;
module.exports.LEAD_PRIORITIES = LEAD_PRIORITIES;
