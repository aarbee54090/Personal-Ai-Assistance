const mongoose = require('mongoose');
const Product = require('../models/Product');
const ProductImage = require('../models/ProductImage');
const ContentItem = require('../models/ContentItem');
const Task = require('../models/Task');
const scheduleService = require('../services/planner/scheduleService');
const taskLinks = require('../services/gts/taskLinks');
const { generateSeo, seoCompleteness, slugify } = require('../services/gts/seoService');
const { getProfile } = require('../services/gts/businessContext');
const { httpError, cleanString, cleanText, cleanList, cleanUrl, cleanNumber } = require('../services/gts/sanitize');

const MAX_IMAGES = 10;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

// Every product response carries its SEO completeness.
function withSeo(product) {
  const plain = product.toObject ? product.toObject() : product;
  return { ...plain, seoCompleteness: seoCompleteness(plain) };
}

function productFields(body) {
  const f = {};
  for (const [key, max] of Object.entries({ name: 150, sport: 60, category: 60 })) {
    if (body[key] !== undefined) f[key] = cleanString(body[key], max);
  }
  if (body.description !== undefined) f.description = cleanText(body.description, 3000);
  if (body.price !== undefined) {
    f.price = cleanNumber(body.price, { min: 0 });
    if (f.price === null && body.price !== '' && body.price !== null) throw httpError(400, 'Price must be a positive number.');
  }
  if (body.sizes !== undefined) f.sizes = cleanList(body.sizes, { maxItems: 20, maxLen: 20 });
  if (body.colors !== undefined) f.colors = cleanList(body.colors, { maxItems: 20, maxLen: 40 });
  if (body.status !== undefined) {
    if (!['draft', 'active'].includes(body.status)) throw httpError(400, 'Status must be draft or active.');
    f.status = body.status;
  }
  const seo = body.seo;
  if (seo && typeof seo === 'object') {
    if (seo.title !== undefined) f['seo.title'] = cleanString(seo.title, 70);
    if (seo.metaDescription !== undefined) f['seo.metaDescription'] = cleanString(seo.metaDescription, 200);
    if (seo.slug !== undefined) f['seo.slug'] = slugify(seo.slug);
    if (seo.keywords !== undefined) f['seo.keywords'] = cleanList(seo.keywords, { maxItems: 15, maxLen: 80 }).map((k) => k.toLowerCase());
    if (seo.faq !== undefined) {
      f['seo.faq'] = (Array.isArray(seo.faq) ? seo.faq : [])
        .map((q) => ({ question: cleanString(q && q.question, 200), answer: cleanText(q && q.answer, 600) }))
        .filter((q) => q.question && q.answer)
        .slice(0, 10);
    }
    if (seo.productDescription !== undefined) f['seo.productDescription'] = cleanText(seo.productDescription, 2000);
    if (seo.socialCaption !== undefined) f['seo.socialCaption'] = cleanText(seo.socialCaption, 1000);
    if (seo.status !== undefined) {
      if (!['none', 'draft', 'approved'].includes(seo.status)) throw httpError(400, 'SEO status must be none, draft or approved.');
      f['seo.status'] = seo.status;
    }
  }
  return f;
}

async function findProduct(id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Product not found');
  const product = await Product.findById(id);
  if (!product) throw httpError(404, 'Product not found');
  return product;
}

exports.listProducts = async (req, res, next) => {
  try {
    res.json((await Product.find().sort({ updatedAt: -1 }).limit(500)).map(withSeo));
  } catch (err) {
    next(err);
  }
};

exports.getProduct = async (req, res, next) => {
  try {
    res.json(withSeo(await findProduct(req.params.id)));
  } catch (err) {
    next(err);
  }
};

exports.createProduct = async (req, res, next) => {
  try {
    const fields = productFields(req.body || {});
    if (!fields.name) throw httpError(400, 'Give the product a name.');
    res.status(201).json(withSeo(await Product.create(fields)));
  } catch (err) {
    next(err);
  }
};

exports.updateProduct = async (req, res, next) => {
  try {
    const product = await findProduct(req.params.id);
    const fields = productFields(req.body || {});
    if (fields.name === '') throw httpError(400, 'Give the product a name.');
    product.set(fields);
    await product.save();
    res.json(withSeo(product));
  } catch (err) {
    next(err);
  }
};

// Removes its stored photos and pending SEO tasks; content that featured it
// keeps existing, just unlinked.
exports.deleteProduct = async (req, res, next) => {
  try {
    const product = await findProduct(req.params.id);
    await ProductImage.deleteMany({ productId: product._id });
    await ContentItem.updateMany({ productId: product._id }, { $set: { productId: null } });
    const removed = await Task.deleteMany({ productId: product._id, status: 'pending' });
    await product.deleteOne();
    if (removed.deletedCount) await scheduleService.recalculateForToday();
    res.json({ status: 'deleted' });
  } catch (err) {
    next(err);
  }
};

// multipart `image` (an upload) or JSON { url } (a photo already online).
exports.addImage = async (req, res, next) => {
  try {
    const product = await findProduct(req.params.id);
    if (product.images.length >= MAX_IMAGES) throw httpError(400, `A product can have at most ${MAX_IMAGES} photos.`);
    const alt = cleanString(req.body && req.body.alt, 125);
    if (req.file) {
      if (!IMAGE_TYPES.includes(req.file.mimetype)) throw httpError(400, 'Upload a JPEG, PNG, WebP or GIF image.');
      const stored = await ProductImage.create({
        productId: product._id,
        data: req.file.buffer,
        contentType: req.file.mimetype,
        size: req.file.size,
      });
      product.images.push({ imageId: stored._id, alt });
    } else {
      const url = cleanUrl(req.body && req.body.url);
      if (!url) throw httpError(400, 'Choose a photo to upload, or give a link to one.');
      product.images.push({ url, alt });
    }
    await product.save();
    res.status(201).json(withSeo(product));
  } catch (err) {
    next(err);
  }
};

exports.updateImage = async (req, res, next) => {
  try {
    const product = await findProduct(req.params.id);
    const image = product.images.id(req.params.entryId);
    if (!image) throw httpError(404, 'Photo not found');
    if (req.body.alt !== undefined) image.alt = cleanString(req.body.alt, 125);
    await product.save();
    res.json(withSeo(product));
  } catch (err) {
    next(err);
  }
};

exports.deleteImage = async (req, res, next) => {
  try {
    const product = await findProduct(req.params.id);
    const image = product.images.id(req.params.entryId);
    if (!image) throw httpError(404, 'Photo not found');
    if (image.imageId) await ProductImage.deleteOne({ _id: image.imageId, productId: product._id });
    image.deleteOne();
    await product.save();
    res.json(withSeo(product));
  } catch (err) {
    next(err);
  }
};

// Stored photo bytes. Ids never get reused, so the response can be cached forever.
exports.serveImage = async (req, res, next) => {
  try {
    const { id, imageId } = req.params;
    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(imageId)) throw httpError(404, 'Photo not found');
    const image = await ProductImage.findOne({ _id: imageId, productId: id });
    if (!image) throw httpError(404, 'Photo not found');
    res.set({ 'Content-Type': image.contentType, 'Cache-Control': 'public, max-age=31536000, immutable' });
    res.send(image.data);
  } catch (err) {
    next(err);
  }
};

// Writes an SEO *draft*; empty photo alt texts get the generated ones, alt
// texts the user already wrote are kept.
exports.generateSeo = async (req, res, next) => {
  try {
    const product = await findProduct(req.params.id);
    const { seo, altTexts, photosDescribed } = await generateSeo({ product, profile: await getProfile() });
    product.set({ seo });
    product.images.forEach((image, i) => {
      if (!image.alt && altTexts[i]) image.alt = altTexts[i];
    });
    await product.save();
    res.json({ ...withSeo(product), photosDescribed });
  } catch (err) {
    next(err);
  }
};

exports.createSeoTask = async (req, res, next) => {
  try {
    const product = await findProduct(req.params.id);
    const { score, missing } = seoCompleteness(product);
    if (score === 100) throw httpError(400, 'SEO for this product is already complete.');
    const { task, created } = await taskLinks.createSeoTask(product, missing);
    if (created) await scheduleService.recalculateForToday();
    res.status(created ? 201 : 200).json({ task, created });
  } catch (err) {
    next(err);
  }
};
