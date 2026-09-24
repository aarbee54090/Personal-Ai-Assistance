const NewsSource = require('../../models/NewsSource');

// Credibility is 0-20 and set by hand here, never by the AI: established
// newsrooms with editorial standards score highest; official company blogs
// are credible about their own announcements but are marked isOfficial so
// the card can say "official statement" rather than presenting it as
// independent reporting.
const DEFAULT_SOURCES = [
  // AI
  { name: 'TechCrunch AI', feedUrl: 'https://techcrunch.com/category/artificial-intelligence/feed/', homepage: 'https://techcrunch.com', category: 'ai', credibility: 15 },
  { name: 'The Verge AI', feedUrl: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', homepage: 'https://www.theverge.com', category: 'ai', credibility: 15 },
  { name: 'MIT Technology Review', feedUrl: 'https://www.technologyreview.com/topic/artificial-intelligence/feed', homepage: 'https://www.technologyreview.com', category: 'ai', credibility: 18 },
  { name: 'OpenAI', feedUrl: 'https://openai.com/news/rss.xml', homepage: 'https://openai.com/news', category: 'ai', credibility: 16, isOfficial: true },
  { name: 'Google AI Blog', feedUrl: 'https://blog.google/technology/ai/rss/', homepage: 'https://blog.google/technology/ai/', category: 'ai', credibility: 16, isOfficial: true },
  // Technology
  { name: 'Ars Technica', feedUrl: 'https://feeds.arstechnica.com/arstechnica/index', homepage: 'https://arstechnica.com', category: 'technology', credibility: 17 },
  { name: 'The Verge', feedUrl: 'https://www.theverge.com/rss/index.xml', homepage: 'https://www.theverge.com', category: 'technology', credibility: 15 },
  { name: 'TechCrunch', feedUrl: 'https://techcrunch.com/feed/', homepage: 'https://techcrunch.com', category: 'technology', credibility: 15 },
  { name: 'BleepingComputer', feedUrl: 'https://www.bleepingcomputer.com/feed/', homepage: 'https://www.bleepingcomputer.com', category: 'technology', credibility: 16 },
  { name: 'Hacker News (300+ points)', feedUrl: 'https://hnrss.org/frontpage?points=300', homepage: 'https://news.ycombinator.com', category: 'technology', credibility: 11 },
  // Politics
  { name: 'BBC World', feedUrl: 'https://feeds.bbci.co.uk/news/world/rss.xml', homepage: 'https://www.bbc.com/news/world', category: 'politics', credibility: 19 },
  { name: 'BBC Politics', feedUrl: 'https://feeds.bbci.co.uk/news/politics/rss.xml', homepage: 'https://www.bbc.com/news/politics', category: 'politics', credibility: 19 },
  { name: 'NPR Politics', feedUrl: 'https://feeds.npr.org/1014/rss.xml', homepage: 'https://www.npr.org/sections/politics/', category: 'politics', credibility: 18 },
  { name: 'The Guardian World', feedUrl: 'https://www.theguardian.com/world/rss', homepage: 'https://www.theguardian.com/world', category: 'politics', credibility: 17 },
  { name: 'Al Jazeera', feedUrl: 'https://www.aljazeera.com/xml/rss/all.xml', homepage: 'https://www.aljazeera.com', category: 'politics', credibility: 16 },
  { name: 'The Kathmandu Post', feedUrl: 'https://kathmandupost.com/rss', homepage: 'https://kathmandupost.com', category: 'politics', credibility: 15 },
  // Business
  { name: 'BBC Business', feedUrl: 'https://feeds.bbci.co.uk/news/business/rss.xml', homepage: 'https://www.bbc.com/news/business', category: 'business', credibility: 19 },
  { name: 'CNBC', feedUrl: 'https://www.cnbc.com/id/100003114/device/rss/rss.html', homepage: 'https://www.cnbc.com', category: 'business', credibility: 16 },
  { name: 'The Guardian Business', feedUrl: 'https://www.theguardian.com/uk/business/rss', homepage: 'https://www.theguardian.com/business', category: 'business', credibility: 17 },
  { name: 'TechCrunch Venture', feedUrl: 'https://techcrunch.com/category/venture/feed/', homepage: 'https://techcrunch.com', category: 'business', credibility: 15 },
];

// Inserts any default source that doesn't exist yet. Existing ones are left
// alone, so a source you disabled stays disabled across restarts.
async function ensureDefaultSources() {
  await NewsSource.bulkWrite(
    DEFAULT_SOURCES.map((s) => ({
      updateOne: { filter: { name: s.name }, update: { $setOnInsert: s }, upsert: true },
    }))
  );
}

async function getEnabledSources(blockedSourceNames) {
  const blocked = new Set(blockedSourceNames || []);
  const sources = await NewsSource.find({ enabled: true });
  return sources.filter((s) => !blocked.has(s.name));
}

module.exports = { DEFAULT_SOURCES, ensureDefaultSources, getEnabledSources };
