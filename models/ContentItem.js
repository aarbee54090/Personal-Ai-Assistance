const mongoose = require('mongoose');

const CONTENT_FORMATS = ['post', 'carousel', 'reel', 'story', 'blog', 'article'];
const CONTENT_PLATFORMS = ['instagram', 'facebook', 'linkedin', 'youtube', 'website', 'whatsapp', 'other'];
// ready_for_creation = the brief is complete and it's waiting to be made
// (in Canva etc.) -- the assistant plans content, it never generates media.
const CONTENT_STATUSES = ['idea', 'planned', 'ready_for_creation', 'created', 'scheduled', 'published'];

const contentItemSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    objective: { type: String, default: '' },
    platform: { type: String, enum: CONTENT_PLATFORMS, default: 'instagram' },
    format: { type: String, enum: CONTENT_FORMATS, default: 'post' },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
    hook: { type: String, default: '' },
    concept: { type: String, default: '' }, // the creative brief
    scenes: { type: [{ time: String, description: String }], default: [] },
    caption: { type: String, default: '' },
    cta: { type: String, default: '' },
    hashtags: { type: [String], default: [] },
    assetsRequired: { type: [String], default: [] },
    status: { type: String, enum: CONTENT_STATUSES, default: 'idea' },
    scheduledFor: { type: Date, default: null },
    publishedUrl: { type: String, default: '' },
    source: { type: String, enum: ['manual', 'ai'], default: 'manual' },
    notes: { type: String, default: '' },
    performance: {
      reach: { type: Number, min: 0, default: null },
      likes: { type: Number, min: 0, default: null },
      comments: { type: Number, min: 0, default: null },
      shares: { type: Number, min: 0, default: null },
      saves: { type: Number, min: 0, default: null },
      enquiries: { type: Number, min: 0, default: null },
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ContentItem', contentItemSchema);
module.exports.CONTENT_FORMATS = CONTENT_FORMATS;
module.exports.CONTENT_PLATFORMS = CONTENT_PLATFORMS;
module.exports.CONTENT_STATUSES = CONTENT_STATUSES;
