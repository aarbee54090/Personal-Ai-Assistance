const mongoose = require('mongoose');

// A feed the collector reads. `credibility` (0-20) is a fixed, human-set
// rating that feeds straight into the importance score -- it is never
// decided by the AI. Default sources are seeded by sourceManager; the user
// can disable any of them.
const newsSourceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true },
    feedUrl: { type: String, required: true },
    homepage: { type: String, default: '' },
    category: { type: String, enum: ['ai', 'technology', 'politics', 'business'], required: true },
    credibility: { type: Number, min: 0, max: 20, default: 12 },
    isOfficial: { type: Boolean, default: false }, // company's own blog/newsroom
    enabled: { type: Boolean, default: true },
    lastFetchedAt: { type: Date, default: null },
    lastItemCount: { type: Number, default: 0 },
    lastError: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('NewsSource', newsSourceSchema);
