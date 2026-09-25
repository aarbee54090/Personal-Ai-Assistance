const mongoose = require('mongoose');
const { WORKSPACES, DEFAULT_WORKSPACE } = require('../utils/workspace');

const TASK_CATEGORIES = ['general', 'sales', 'content', 'seo', 'website', 'admin'];

const taskSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    // Filters views and chat context only -- the planner schedules every
    // workspace's tasks together (see utils/workspace.js).
    workspace: { type: String, enum: WORKSPACES, default: DEFAULT_WORKSPACE },
    // What kind of work it is. GTS work uses sales/content/seo/website/admin;
    // 'general' covers everything else, including every older task.
    category: { type: String, enum: TASK_CATEGORIES, default: 'general' },
    // Set when the task was created from a GTS record, so finishing it can
    // update that record (services/gts/taskLinks.js) -- e.g. completing a
    // follow-up marks its lead contacted.
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null },
    contentId: { type: mongoose.Schema.Types.ObjectId, ref: 'ContentItem', default: null },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
    // Standalone tasks (no goal) are allowed by design.
    goalId: { type: mongoose.Schema.Types.ObjectId, ref: 'Goal', default: null },
    impact: { type: Number, min: 1, max: 5, default: null },
    effortMinutes: { type: Number, default: null },
    energyRequired: { type: String, enum: ['low', 'medium', 'high'], default: null },
    deadline: { type: Date, default: null },
    scheduledFor: { type: Date, default: null },
    // A fixed-time commitment (e.g. a meeting) is not ranked or placed by
    // the scheduling engine -- it's carved out of availability first, and
    // everything else is scheduled around it.
    fixedStart: { type: Date, default: null },
    fixedEnd: { type: Date, default: null },
    recurrence: {
      enabled: { type: Boolean, default: false },
      frequency: { type: String, enum: ['daily', 'weekly'], default: null },
      days: { type: [String], default: [] },
    },
    // Set on a generated daily instance, pointing back at its recurring
    // template (status: 'template') -- lets the planner/pattern layer trace
    // an instance to the rule that spawned it.
    recurrenceTemplateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', default: null },
    // 'YYYY-MM-DD' the instance was generated for -- makes recurrenceService
    // idempotent (won't create a second instance if the job runs twice).
    instanceDate: { type: String, default: null },
    status: {
      type: String,
      // 'template' is a recurrence rule, not a real task -- every existing
      // query in the app filters to status:'pending', so a template is
      // automatically invisible to ranking/scheduling without touching them.
      enum: ['pending', 'done', 'skipped', 'deferred', 'template'],
      default: 'pending',
    },
    rescheduleCount: { type: Number, default: 0 },
    nudgeCountToday: { type: Number, default: 0 },
    lastNudgeAt: { type: Date, default: null },
    estimateSource: { type: String, enum: ['ai', 'user'], default: 'ai' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Task', taskSchema);
module.exports.TASK_CATEGORIES = TASK_CATEGORIES;
