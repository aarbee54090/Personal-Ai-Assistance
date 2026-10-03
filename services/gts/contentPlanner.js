// Content strategy for GTS: turns a campaign brief into concrete content
// items (objective, format, hook, shot list, caption, assets needed), or
// writes the brief for one existing idea. It plans; it never generates
// images or video -- the output is a brief someone makes in Canva/on a
// phone, using real photos.

const { askJson } = require('./ai');
const { profileSummary } = require('./businessContext');
const { CONTENT_FORMATS, CONTENT_PLATFORMS } = require('../../models/ContentItem');
const { cleanString, cleanText, cleanList, pickEnum, isDateString } = require('./sanitize');
const { shiftDateString, dueDateFor } = require('../../utils/today');

const MAX_ITEMS = 7;
const VIDEO_FORMATS = ['reel', 'story'];

const RULES = `Rules:
- Never invent a product, price, fabric, feature or offer that isn't in the business profile or the brief.
- assetsRequired lists real things the person must have ready, e.g. "Team kit front photo", "GTS logo" -- real photos, never stock or AI imagery.
- For reels and stories, "scenes" breaks the video into timed shots ("0-2s", "2-5s"...); for other formats use [].
- Captions sound like the brand voice and end with the call to action. Hashtags start with #.`;

const FIELDS = `"title": "...", "objective": "...", "platform": "${CONTENT_PLATFORMS.join('|')}", "format": "${CONTENT_FORMATS.join('|')}", "hook": "...", "concept": "...", "scenes": [{"time": "0-2s", "description": "..."}], "caption": "...", "cta": "...", "hashtags": ["#..."], "assetsRequired": ["..."]`;

const PLAN_PROMPT = `You are the content strategist for a custom sportswear business. You plan social media and website content whose job is to bring in team orders and enquiries. You write briefs a person can produce in Canva or on a phone.
${RULES}
- "day" is which day of the plan (1 = first day) the piece should go out; spread pieces across the days.

Respond with ONLY a JSON array, no prose, no markdown:
[{${FIELDS}, "day": 1}]`;

const BRIEF_PROMPT = `You are the content strategist for a custom sportswear business. Write the full production brief for ONE content idea, so a person can make it in Canva or on a phone.
${RULES}

Respond with ONLY a JSON object, no prose, no markdown:
{${FIELDS}}`;

function cleanHashtags(value) {
  return cleanList(value, { maxItems: 15, maxLen: 40 })
    .map((h) => `#${h.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '')}`)
    .filter((h) => h.length > 1);
}

// Shared by plan items and single briefs.
function cleanBrief(raw, fallbackPlatform) {
  const format = pickEnum(raw.format, CONTENT_FORMATS, 'post');
  const scenes = VIDEO_FORMATS.includes(format) && Array.isArray(raw.scenes)
    ? raw.scenes
        .map((s) => ({ time: cleanString(s && s.time, 20), description: cleanString(s && s.description, 300) }))
        .filter((s) => s.description)
        .slice(0, 10)
    : [];
  return {
    title: cleanString(raw.title, 150),
    objective: cleanString(raw.objective, 300),
    platform: pickEnum(raw.platform, CONTENT_PLATFORMS, fallbackPlatform || 'instagram'),
    format,
    hook: cleanString(raw.hook, 200),
    concept: cleanText(raw.concept, 1500),
    scenes,
    caption: cleanText(raw.caption, 2200),
    cta: cleanString(raw.cta, 200),
    hashtags: cleanHashtags(raw.hashtags),
    assetsRequired: cleanList(raw.assetsRequired, { maxItems: 10, maxLen: 150 }),
  };
}

// Returns item fields ready for ContentItem.create (status 'planned': the
// brief is drafted and waiting for review).
async function planContent({ brief, count, platform, startDate, profile }) {
  const n = Math.min(Math.max(Number(count) || 3, 1), MAX_ITEMS);
  const prefer = platform && CONTENT_PLATFORMS.includes(platform) ? platform : null;
  const prompt = `BUSINESS PROFILE\n${profileSummary(profile)}\n\nCAMPAIGN BRIEF\n${cleanText(brief, 2000)}\n\nPlan exactly ${n} content piece${n === 1 ? '' : 's'}${prefer ? ` for ${prefer}` : ''}, over ${Math.max(n, 3)} days.`;

  const raw = await askJson(PLAN_PROMPT, prompt, 'contentPlan');
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.items) ? raw.items : [];
  const start = isDateString(startDate) ? startDate : null;

  return list
    .filter((r) => r && typeof r === 'object')
    .map((r) => {
      const item = cleanBrief(r, prefer);
      const day = Number(r.day);
      const scheduledFor = start && Number.isInteger(day) && day >= 1 && day <= 31 ? dueDateFor(shiftDateString(start, day - 1)) : null;
      return { ...item, scheduledFor, status: 'planned', source: 'ai' };
    })
    .filter((item) => item.title)
    .slice(0, n);
}

// Brief fields for one existing item. Title/platform/format stay the user's;
// everything else is (re)written.
async function writeBrief({ item, profile }) {
  const prompt = `BUSINESS PROFILE\n${profileSummary(profile)}\n\nCONTENT IDEA\nTitle: ${item.title}\nObjective: ${item.objective || '(not given -- choose one that drives enquiries)'}\nPlatform: ${item.platform}\nFormat: ${item.format}${item.notes ? `\nNotes: ${item.notes}` : ''}`;
  const raw = await askJson(BRIEF_PROMPT, prompt, 'contentBrief');
  const obj = Array.isArray(raw) ? raw[0] || {} : raw || {};
  const brief = cleanBrief({ ...obj, format: item.format, platform: item.platform }, item.platform);
  return {
    objective: item.objective || brief.objective,
    hook: brief.hook,
    concept: brief.concept,
    scenes: brief.scenes,
    caption: brief.caption,
    cta: brief.cta,
    hashtags: brief.hashtags,
    assetsRequired: brief.assetsRequired,
  };
}

module.exports = { planContent, writeBrief, cleanBrief, cleanHashtags, MAX_ITEMS };
