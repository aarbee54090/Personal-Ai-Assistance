const BusinessProfile = require('../models/BusinessProfile');
const { getProfile } = require('../services/gts/businessContext');
const {
  cleanString,
  cleanText,
  cleanList,
  cleanUrl,
  cleanSocialLinks,
  cleanNumber,
  httpError,
} = require('../services/gts/sanitize');

exports.getProfile = async (req, res, next) => {
  try {
    res.json(await getProfile());
  } catch (err) {
    next(err);
  }
};

// Only the fields present in the body change.
exports.updateProfile = async (req, res, next) => {
  try {
    const b = req.body || {};
    const update = {};
    for (const [key, max] of Object.entries({ name: 120, shortName: 30, industry: 120, currency: 10 })) {
      if (b[key] !== undefined) update[key] = cleanString(b[key], max);
    }
    for (const key of ['description', 'pricingNotes', 'brandVoice']) {
      if (b[key] !== undefined) update[key] = cleanText(b[key], 2000);
    }
    if (b.website !== undefined) {
      update.website = cleanUrl(b.website);
      if (cleanString(b.website) && !update.website) throw httpError(400, "That website link doesn't look right.");
    }
    if (b.socialLinks !== undefined) update.socialLinks = cleanSocialLinks(b.socialLinks);
    for (const key of ['sports', 'targetCustomers', 'locations']) {
      if (b[key] !== undefined) update[key] = cleanList(b[key], { maxItems: 20, maxLen: 80 });
    }
    if (b.followUpDays !== undefined) {
      const days = cleanNumber(b.followUpDays, { min: 1, max: 60 });
      if (!days) throw httpError(400, 'Follow-up gap must be between 1 and 60 days.');
      update.followUpDays = Math.round(days);
    }
    await BusinessProfile.findOneAndUpdate(
      { key: 'gts' },
      { $set: update },
      { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
    );
    res.json(await getProfile());
  } catch (err) {
    next(err);
  }
};
