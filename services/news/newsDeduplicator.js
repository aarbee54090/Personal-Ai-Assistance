const NewsArticle = require('../../models/NewsArticle');

// "Same story = 1 story", with plain rules -- no AI. Two titles are the same
// story when their significant words overlap enough (Jaccard similarity).
// When several outlets cover one story, the most credible one becomes the
// primary article and the rest are kept as "also reported by", which later
// counts as corroboration in the importance score.

const SAME_STORY_THRESHOLD = 0.45;
const LOOKBACK_DAYS = 4;

const STOPWORDS = new Set(
  ('a an the and or but of to in on for with at by from as is are was were be been it its this that these those ' +
    'after before over under into about amid says said say new will would could can may might has have had not ' +
    'than then what who how why when where which more most just now up out off his her their our your you we they ' +
    'he she them us also still yet via vs')
    .split(' ')
);

function titleTokens(title) {
  return [
    ...new Set(
      String(title)
        .toLowerCase()
        .replace(/['’]s\b/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2 && !STOPWORDS.has(w))
    ),
  ];
}

function jaccard(a, b) {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  const inter = a.filter((x) => setB.has(x)).length;
  return inter / (a.length + b.length - inter);
}

// Two feeds of the same outlet (BBC World + BBC Business, TechCrunch +
// TechCrunch AI) aren't independent corroboration -- compare by domain.
function outletOf(homepage) {
  try {
    return new URL(homepage).hostname.replace(/^www\./, '');
  } catch {
    return homepage || '';
  }
}

function normalizeLink(link) {
  try {
    const u = new URL(link);
    u.hash = '';
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'at_medium', 'at_campaign'].forEach((p) =>
      u.searchParams.delete(p)
    );
    return u.toString();
  } catch {
    return link;
  }
}

// Returns { fresh, counts }. `fresh` are brand-new stories ready to score;
// stories matching something already in the DB are merged into it there.
async function deduplicate(items) {
  const counts = { alreadySeen: 0, duplicates: 0 };

  items.forEach((i) => {
    i.link = normalizeLink(i.link);
    i.titleTokens = titleTokens(i.title);
  });

  // 1. Exact link already stored -> seen before, skip entirely.
  const known = new Set(
    (await NewsArticle.find({ link: { $in: items.map((i) => i.link) } }).select('link')).map((a) => a.link)
  );
  let remaining = items.filter((i) => {
    if (known.has(i.link)) {
      counts.alreadySeen += 1;
      return false;
    }
    return true;
  });

  // 2. Same story within this batch -> keep the most credible version.
  remaining.sort((a, b) => b.credibility - a.credibility);
  const clusters = [];
  for (const item of remaining) {
    const match = clusters.find((c) => jaccard(c.primary.titleTokens, item.titleTokens) >= SAME_STORY_THRESHOLD);
    if (match) {
      const outlet = outletOf(item.sourceHomepage);
      if (outlet !== outletOf(match.primary.sourceHomepage) && !match.others.some((o) => outletOf(o.homepage) === outlet)) {
        match.others.push({ sourceName: item.sourceName, link: item.link, homepage: item.sourceHomepage });
      }
      counts.duplicates += 1;
    } else {
      clusters.push({ primary: item, others: [] });
    }
  }

  // 3. Same story as one stored recently -> add corroboration to that one.
  const since = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const recent = await NewsArticle.find({ publishedAt: { $gte: since } }).select('titleTokens sourceName sourceHomepage alsoReportedBy');
  const fresh = [];
  for (const cluster of clusters) {
    const existing = recent.find((a) => jaccard(a.titleTokens, cluster.primary.titleTokens) >= SAME_STORY_THRESHOLD);
    if (existing) {
      const newReports = [
        { sourceName: cluster.primary.sourceName, link: cluster.primary.link, homepage: cluster.primary.sourceHomepage },
        ...cluster.others,
      ]
        .filter(
          (r) =>
            outletOf(r.homepage) !== outletOf(existing.sourceHomepage) &&
            !existing.alsoReportedBy.some((x) => outletOf(x.link) === outletOf(r.link))
        )
        .map(({ sourceName, link }) => ({ sourceName, link }));
      if (newReports.length) {
        existing.alsoReportedBy.push(...newReports);
        await existing.save();
      }
      counts.duplicates += 1;
    } else {
      cluster.primary.alsoReportedBy = cluster.others.map(({ sourceName, link }) => ({ sourceName, link }));
      fresh.push(cluster.primary);
    }
  }

  return { fresh, counts };
}

module.exports = { deduplicate, titleTokens, jaccard };
