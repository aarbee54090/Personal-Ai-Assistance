// SEO drafts for GTS products, from the real product data and (when a
// vision model answers) a factual description of the real product photos.
// Everything lands as a *draft* on product.seo for the user to review; the
// completeness score is plain code, not AI.

const { askJson, describeImage } = require('./ai');
const { profileSummary } = require('./businessContext');
const ProductImage = require('../../models/ProductImage');
const { cleanString, cleanText, cleanList } = require('./sanitize');

const PHOTOS_TO_DESCRIBE = 2;
const MAX_VISION_BYTES = 4 * 1024 * 1024;

const SEO_PROMPT = `You write SEO and product copy for a custom sportswear business's website.
Strict rules:
- Use ONLY facts from the PRODUCT data and PHOTO NOTES. Never invent fabric, GSM, technology names, certifications, delivery times, discounts or prices.
- If a buyer question can't be answered from the facts, answer by inviting them to enquire -- don't guess.
Fields:
- title: at most 60 characters, includes the product name and its main keyword.
- metaDescription: 140-160 characters, ends with a reason to enquire.
- slug: lowercase words joined by hyphens.
- keywords: 5-10 phrases a team manager or coach would search for.
- faq: 3-5 questions a team buyer asks before ordering, with answers.
- altTexts: one per photo, in photo order, under 125 characters, describing what is visible.
- productDescription: 80-150 words of website copy.
- socialCaption: a short Instagram caption that invites enquiries.

Respond with ONLY a JSON object, no prose, no markdown:
{"title": "...", "metaDescription": "...", "slug": "...", "keywords": ["..."], "faq": [{"question": "...", "answer": "..."}], "altTexts": ["..."], "productDescription": "...", "socialCaption": "..."}`;

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
}

// Cut at a word boundary rather than mid-word.
function fitLength(text, max) {
  const s = cleanString(text, 1000);
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : s.slice(0, max)).replace(/[\s,;:–-]+$/, '');
}

const SEO_CHECKS = [
  ['SEO title', (p) => p.seo.title.length >= 20 && p.seo.title.length <= 60],
  ['Meta description', (p) => p.seo.metaDescription.length >= 70 && p.seo.metaDescription.length <= 160],
  ['URL slug', (p) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.seo.slug)],
  ['Keywords', (p) => p.seo.keywords.length >= 3],
  ['FAQ', (p) => p.seo.faq.filter((f) => f.question && f.answer).length >= 2],
  ['Product description', (p) => (p.seo.productDescription || p.description || '').length >= 100],
  ['Product photo', (p) => p.images.length >= 1],
  ['Alt text', (p) => p.images.length > 0 && p.images.every((i) => i.alt && i.alt.trim())],
];

function seoCompleteness(product) {
  const missing = SEO_CHECKS.filter(([, ok]) => !ok(product)).map(([label]) => label);
  return { score: Math.round(((SEO_CHECKS.length - missing.length) / SEO_CHECKS.length) * 100), missing };
}

async function imageSource(image) {
  if (image.url) return image.url;
  if (!image.imageId) return null;
  const stored = await ProductImage.findById(image.imageId);
  if (!stored || stored.size > MAX_VISION_BYTES) return null;
  return `data:${stored.contentType};base64,${stored.data.toString('base64')}`;
}

function productBlock(p) {
  return [
    `Name: ${p.name}`,
    p.sport && `Sport: ${p.sport}`,
    p.category && `Type: ${p.category}`,
    p.price != null && `Price: ${p.price}`,
    p.sizes.length && `Sizes: ${p.sizes.join(', ')}`,
    p.colors.length && `Colours: ${p.colors.join(', ')}`,
    p.description && `Description: ${p.description}`,
    `Photos: ${p.images.length}`,
  ]
    .filter(Boolean)
    .join('\n');
}

// Returns the fields to write onto the product: { seo, altTexts }.
async function generateSeo({ product, profile }) {
  const notes = [];
  for (const [i, image] of product.images.slice(0, PHOTOS_TO_DESCRIBE).entries()) {
    const src = await imageSource(image);
    const description = src ? await describeImage(src, product.name) : null;
    if (description) notes.push(`Photo ${i + 1}: ${description}`);
  }

  const prompt = `BUSINESS PROFILE\n${profileSummary(profile)}\n\nPRODUCT\n${productBlock(product)}\n\nPHOTO NOTES\n${notes.join('\n') || '(no photo descriptions available -- base alt texts on the product data only)'}`;
  const raw = await askJson(SEO_PROMPT, prompt, 'seo');
  const obj = Array.isArray(raw) ? raw[0] || {} : raw || {};

  const faq = (Array.isArray(obj.faq) ? obj.faq : [])
    .map((f) => ({ question: cleanString(f && f.question, 200), answer: cleanText(f && f.answer, 600) }))
    .filter((f) => f.question && f.answer)
    .slice(0, 6);
  const altTexts = (Array.isArray(obj.altTexts) ? obj.altTexts : []).map((a) => fitLength(a, 125));

  return {
    seo: {
      title: fitLength(obj.title, 60),
      metaDescription: fitLength(obj.metaDescription, 160),
      slug: slugify(obj.slug) || slugify(product.name),
      keywords: cleanList(obj.keywords, { maxItems: 10, maxLen: 80 }).map((k) => k.toLowerCase()),
      faq,
      productDescription: cleanText(obj.productDescription, 2000),
      socialCaption: cleanText(obj.socialCaption, 1000),
      status: 'draft',
      generatedAt: new Date(),
    },
    altTexts,
    photosDescribed: notes.length,
  };
}

module.exports = { generateSeo, seoCompleteness, slugify, fitLength, SEO_CHECKS };
