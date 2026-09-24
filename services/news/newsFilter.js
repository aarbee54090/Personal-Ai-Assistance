// Rule-based stages, before and after the AI -- the AI score is never the
// only gate.
//
//   preFilter()        cheap regex rules drop obvious noise (deals, reviews,
//                      how-tos, live blogs, clickbait) before any AI call.
//   pickCandidates()   caps how many stories reach the AI per run, ranked
//                      by credibility, freshness and corroboration -- this
//                      is what keeps the pipeline inside the free AI limits.
//   tierFor()          the KEEP / DISCARD thresholds.

const MAX_CANDIDATES_PER_RUN = 36; // 6 AI batches of 6
const MAX_PER_SOURCE = 5;
const MAX_SHOWN_PER_RUN = 10;

// Deliberately narrow: "deal"/"review" alone are common in real politics and
// business headlines ("Chagos deal", "UK to review ..."), so only shopping-
// and lifestyle-specific phrasing is matched.
const RULES = [
  { reason: 'Shopping/deals content', pattern: /(best .{0,40} deals|deals? of the (day|week)|\d+% off|coupon|on sale now|best .{0,40} to buy|buying guide|gift guide|prime day|black friday|cyber monday)/i },
  { reason: 'Review / how-to / lifestyle content', pattern: /(^review:|\breview: |hands-on|^how to\b|tips for|\bquiz\b|podcast|newsletter|wordle|crossword|horoscope|recipe)/i },
  { reason: 'Live blog / media roundup', pattern: /(^|\s)(live:|live updates|live blog|as it happened|^watch:|^video:|in pictures|^photos?:)/i },
  { reason: 'Clickbait headline', pattern: /(you won'?t believe|this one trick|what happens next|shocking|jaw-dropping|must see|here'?s why you should)/i },
];

function preFilter(item, prefs) {
  for (const rule of RULES) {
    if (rule.pattern.test(item.title)) return rule.reason;
  }
  const words = item.title.split(/\s+/).length;
  if (words < 4 && item.snippet.length < 40) return 'Too little information';
  if (prefs.blockedSources.includes(item.sourceName)) return 'You blocked this source';
  return null;
}

function candidateRank(item, prefs) {
  const hoursOld = (Date.now() - item.publishedAt.getTime()) / 3600000;
  const sourceWeight = prefs.sourceWeights.get(item.sourceName) || 0;
  return item.credibility + (item.alsoReportedBy || []).length * 4 - hoursOld * 0.3 + sourceWeight;
}

// Balanced selection: without quotas the most credible general outlets
// (BBC) would fill every slot and AI/tech stories would never reach the AI.
// First pass gives each source category an equal share and caps any single
// feed; second pass fills leftover slots by rank.
function pickCandidates(items, prefs) {
  const ranked = [...items].sort((a, b) => candidateRank(b, prefs) - candidateRank(a, prefs));
  const categories = [...new Set(ranked.map((i) => i.sourceCategory))];
  const perCategory = Math.ceil(MAX_CANDIDATES_PER_RUN / Math.max(1, categories.length));
  const perSource = new Map();
  const perCat = new Map();
  const chosen = new Set();

  const take = (item) => {
    chosen.add(item);
    perSource.set(item.sourceName, (perSource.get(item.sourceName) || 0) + 1);
    perCat.set(item.sourceCategory, (perCat.get(item.sourceCategory) || 0) + 1);
  };
  for (const item of ranked) {
    if (chosen.size >= MAX_CANDIDATES_PER_RUN) break;
    if ((perSource.get(item.sourceName) || 0) >= MAX_PER_SOURCE) continue;
    if ((perCat.get(item.sourceCategory) || 0) >= perCategory) continue;
    take(item);
  }
  for (const item of ranked) {
    if (chosen.size >= MAX_CANDIDATES_PER_RUN) break;
    if (chosen.has(item) || (perSource.get(item.sourceName) || 0) >= MAX_PER_SOURCE) continue;
    take(item);
  }

  return { candidates: ranked.filter((i) => chosen.has(i)), overCap: ranked.filter((i) => !chosen.has(i)) };
}

// Score < 60 discard, 60-74 maybe, 75-84 show, 85+ priority.
function tierFor(total) {
  if (total >= 85) return 'priority';
  if (total >= 75) return 'show';
  if (total >= 60) return 'maybe';
  return 'discard';
}

module.exports = { preFilter, pickCandidates, tierFor, MAX_CANDIDATES_PER_RUN, MAX_SHOWN_PER_RUN };
