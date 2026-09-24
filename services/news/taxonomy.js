// The four interest categories and their subtopics. The relevance engine
// classifies every story into exactly one of these (or "other", which is
// always discarded), and feedback/blocking works at the subtopic level.

const CATEGORIES = {
  ai: {
    label: 'AI',
    emoji: '🤖',
    subtopics: [
      'Major model releases',
      'AI agents',
      'AI companies',
      'AI research',
      'AI products',
      'AI regulation',
      'AI funding/acquisitions',
    ],
  },
  technology: {
    label: 'Tech',
    emoji: '💻',
    subtopics: [
      'Developer tools',
      'Cybersecurity',
      'Semiconductors',
      'Cloud',
      'Big Tech',
      'Tech startups',
      'Major product launches',
    ],
  },
  politics: {
    label: 'Politics',
    emoji: '🏛️',
    subtopics: [
      'Major legislation',
      'Elections',
      'Government decisions',
      'International relations',
      'Economic policy',
      'Major geopolitical events',
      'Nepal politics',
    ],
  },
  business: {
    label: 'Business',
    emoji: '📈',
    subtopics: [
      'Startups',
      'Funding',
      'Acquisitions',
      'Major companies',
      'E-commerce',
      'Advertising',
      'Markets/economy',
      'Business models',
    ],
  },
};

const CATEGORY_KEYS = Object.keys(CATEGORIES);

const CONTENT_TYPES = ['reported_fact', 'official_statement', 'analysis', 'opinion'];

module.exports = { CATEGORIES, CATEGORY_KEYS, CONTENT_TYPES };
