// The GTS "business brain": loads the business profile and turns it into
// the context block every GTS prompt (and chat in the GTS workspace) gets.

const BusinessProfile = require('../../models/BusinessProfile');

const DEFAULTS = { name: 'GoalThaliSports', shortName: 'GTS', industry: 'Custom sportswear' };

// Always returns a usable profile; `saved: false` means it's still the
// defaults and the user hasn't filled it in yet.
async function getProfile() {
  const doc = await BusinessProfile.findOne({ key: 'gts' });
  if (doc) return { ...doc.toObject(), saved: true };
  const { _id, ...defaults } = new BusinessProfile(DEFAULTS).toObject();
  return { ...defaults, saved: false };
}

function profileSummary(profile) {
  const name = profile.shortName && profile.shortName !== profile.name ? `${profile.name} (${profile.shortName})` : profile.name;
  const lines = [
    `Business: ${name || 'GTS'}${profile.industry ? ` — ${profile.industry}` : ''}`,
    profile.description && `About: ${profile.description}`,
    profile.sports?.length && `Sports served: ${profile.sports.join(', ')}`,
    profile.targetCustomers?.length && `Target customers: ${profile.targetCustomers.join(', ')}`,
    profile.locations?.length && `Locations served: ${profile.locations.join(', ')}`,
    profile.pricingNotes && `Pricing: ${profile.pricingNotes}`,
    profile.brandVoice && `Brand voice: ${profile.brandVoice}`,
    profile.website && `Website: ${profile.website}`,
    profile.socialLinks?.length && `Social: ${profile.socialLinks.join(', ')}`,
    profile.currency && `Currency: ${profile.currency}`,
  ];
  return lines.filter(Boolean).join('\n');
}

module.exports = { getProfile, profileSummary, DEFAULTS };
