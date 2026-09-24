const Parser = require('rss-parser');

// Reads every enabled feed in parallel and normalizes items into one shape.
// A feed that fails (timeout, 404, bad XML) is recorded on the source and
// skipped -- one broken feed never stops the run.

const FETCH_TIMEOUT_MS = 15000;
const MAX_AGE_HOURS = 36;
const MAX_ITEMS_PER_SOURCE = 40;

const parser = new Parser({
  timeout: FETCH_TIMEOUT_MS,
  headers: { 'User-Agent': 'Mozilla/5.0 (VarshaAI personal news reader)' },
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnail', { keepArray: true }],
      ['media:group', 'mediaGroup'],
    ],
  },
});

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstImage(item) {
  const candidates = [];
  for (const m of item.mediaContent || []) {
    const attrs = m && m.$;
    if (attrs && attrs.url && (!attrs.medium || attrs.medium === 'image')) {
      candidates.push({ url: attrs.url, width: Number(attrs.width) || 0 });
    }
  }
  for (const m of item.mediaThumbnail || []) {
    if (m && m.$ && m.$.url) candidates.push({ url: m.$.url, width: Number(m.$.width) || 0 });
  }
  if (item.enclosure && item.enclosure.url && /^image\//.test(item.enclosure.type || 'image/')) {
    candidates.push({ url: item.enclosure.url, width: 0 });
  }
  // Some feeds (Verge, TechCrunch) only embed the image in the HTML body.
  const html = item['content:encoded'] || item.content || '';
  const imgMatch = /<img[^>]+src=["']([^"']+)["']/i.exec(html);
  if (imgMatch) candidates.push({ url: imgMatch[1], width: 0 });

  const usable = candidates.filter((c) => /^https:\/\//.test(c.url));
  usable.sort((a, b) => b.width - a.width); // prefer the largest rendition
  return usable.length ? usable[0].url : null;
}

async function collectFromSource(source) {
  const feed = await parser.parseURL(source.feedUrl);
  const cutoff = Date.now() - MAX_AGE_HOURS * 60 * 60 * 1000;

  return (feed.items || [])
    .map((item) => {
      const publishedAt = new Date(item.isoDate || item.pubDate || Date.now());
      const snippet = stripHtml(item.contentSnippet || item.summary || item.content || item['content:encoded'] || '');
      return {
        title: stripHtml(item.title),
        link: (item.link || item.guid || '').trim(),
        publishedAt: isNaN(publishedAt) ? new Date() : publishedAt,
        snippet: snippet.slice(0, 1200),
        feedImageUrl: firstImage(item),
        sourceName: source.name,
        sourceHomepage: source.homepage,
        sourceCategory: source.category,
        credibility: source.credibility,
        isOfficial: source.isOfficial,
      };
    })
    .filter((i) => i.title && /^https?:\/\//.test(i.link) && i.publishedAt.getTime() >= cutoff)
    .slice(0, MAX_ITEMS_PER_SOURCE);
}

async function collectAll(sources) {
  const errors = [];
  const results = await Promise.all(
    sources.map(async (source) => {
      try {
        const items = await collectFromSource(source);
        source.lastFetchedAt = new Date();
        source.lastItemCount = items.length;
        source.lastError = null;
        await source.save();
        return items;
      } catch (err) {
        source.lastError = err.message.slice(0, 300);
        source.lastFetchedAt = new Date();
        await source.save();
        errors.push(`${source.name}: ${err.message.slice(0, 120)}`);
        return [];
      }
    })
  );
  return { items: results.flat(), errors };
}

module.exports = { collectAll, stripHtml };
