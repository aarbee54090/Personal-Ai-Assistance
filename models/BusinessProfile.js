const mongoose = require('mongoose');

// The "business brain": what the assistant needs to know about GTS to write
// content, SEO and lead research that fit the business. One document; read
// through services/gts/businessContext.js, which fills in defaults when it
// hasn't been saved yet.
const businessProfileSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'gts', unique: true },
    name: { type: String, default: '' },
    shortName: { type: String, default: '' },
    industry: { type: String, default: '' },
    description: { type: String, default: '' },
    website: { type: String, default: '' },
    socialLinks: { type: [String], default: [] },
    sports: { type: [String], default: [] },
    targetCustomers: { type: [String], default: [] },
    locations: { type: [String], default: [] },
    pricingNotes: { type: String, default: '' },
    brandVoice: { type: String, default: '' },
    currency: { type: String, default: 'Rs' },
    // Default gap between contacts when scheduling a lead's next follow-up.
    followUpDays: { type: Number, min: 1, max: 60, default: 3 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('BusinessProfile', businessProfileSchema);
