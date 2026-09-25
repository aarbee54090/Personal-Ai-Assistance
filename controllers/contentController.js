const mongoose = require('mongoose');
const ContentItem = require('../models/ContentItem');
const Product = require('../models/Product');
const Task = require('../models/Task');
const scheduleService = require('../services/planner/scheduleService');
const taskLinks = require('../services/gts/taskLinks');
const { planContent, writeBrief, cleanHashtags, MAX_ITEMS } = require('../services/gts/contentPlanner');
const { getProfile } = require('../services/gts/businessContext');
const {
  httpError,
  cleanString,
  cleanText,
  cleanList,
  cleanUrl,
  cleanNumber,
  isDateString,
} = require('../services/gts/sanitize');
const { dueDateFor } = require('../utils/today');

const { CONTENT_FORMATS, CONTENT_PLATFORMS, CONTENT_STATUSES } = ContentItem;
const PERFORMANCE_KEYS = ['reach', 'likes', 'comments', 'shares', 'saves', 'enquiries'];

function oneOf(value, allowed, label) {
  if (!allowed.includes(value)) throw httpError(400, `${label} must be one of: ${allowed.join(', ')}.`);
  return value;
}

// Only the fields present in `body`.
function contentFields(body) {
  const f = {};
  for (const [key, max] of Object.entries({ title: 150, objective: 300, hook: 200, cta: 200 })) {
    if (body[key] !== undefined) f[key] = cleanString(body[key], max);
  }
  for (const [key, max] of Object.entries({ concept: 1500, caption: 2200, notes: 3000 })) {
    if (body[key] !== undefined) f[key] = cleanText(body[key], max);
  }
  if (body.platform !== undefined) f.platform = oneOf(body.platform, CONTENT_PLATFORMS, 'Platform');
  if (body.format !== undefined) f.format = oneOf(body.format, CONTENT_FORMATS, 'Format');
  if (body.status !== undefined) f.status = oneOf(body.status, CONTENT_STATUSES, 'Status');
  if (body.productId !== undefined) {
    if (body.productId && !mongoose.isValidObjectId(body.productId)) throw httpError(400, 'Unknown product.');
    f.productId = body.productId || null;
  }
  if (body.scenes !== undefined) {
    f.scenes = (Array.isArray(body.scenes) ? body.scenes : [])
      .map((s) => ({ time: cleanString(s && s.time, 20), description: cleanString(s && s.description, 300) }))
      .filter((s) => s.description)
      .slice(0, 12);
  }
  if (body.hashtags !== undefined) f.hashtags = cleanHashtags(body.hashtags);
  if (body.assetsRequired !== undefined) f.assetsRequired = cleanList(body.assetsRequired, { maxItems: 15, maxLen: 150 });
  if (body.scheduledFor !== undefined) {
    if (!body.scheduledFor) f.scheduledFor = null;
    else if (isDateString(body.scheduledFor)) f.scheduledFor = dueDateFor(body.scheduledFor);
    else throw httpError(400, 'Scheduled date must be YYYY-MM-DD.');
  }
  if (body.publishedUrl !== undefined) {
    f.publishedUrl = cleanUrl(body.publishedUrl);
    if (cleanString(body.publishedUrl) && !f.publishedUrl) throw httpError(400, "That post link doesn't look right.");
  }
  if (body.performance && typeof body.performance === 'object') {
    for (const key of PERFORMANCE_KEYS) {
      if (body.performance[key] !== undefined) f[`performance.${key}`] = cleanNumber(body.performance[key], { min: 0 });
    }
  }
  return f;
}

async function findItem(id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Content item not found');
  const item = await ContentItem.findById(id);
  if (!item) throw httpError(404, 'Content item not found');
  return item;
}

exports.listContent = async (req, res, next) => {
  try {
    const filter = CONTENT_STATUSES.includes(req.query.status) ? { status: req.query.status } : {};
    res.json(await ContentItem.find(filter).sort({ createdAt: -1 }).limit(500));
  } catch (err) {
    next(err);
  }
};

exports.getContent = async (req, res, next) => {
  try {
    const item = await findItem(req.params.id);
    const tasks = await Task.find({ contentId: item._id }, 'title status deadline').sort({ createdAt: -1 }).limit(10);
    res.json({ ...item.toObject(), tasks });
  } catch (err) {
    next(err);
  }
};

exports.createContent = async (req, res, next) => {
  try {
    const fields = contentFields(req.body || {});
    if (!fields.title) throw httpError(400, 'Give the content a title.');
    res.status(201).json(await ContentItem.create({ ...fields, source: 'manual' }));
  } catch (err) {
    next(err);
  }
};

exports.updateContent = async (req, res, next) => {
  try {
    const item = await findItem(req.params.id);
    const fields = contentFields(req.body || {});
    if (fields.title === '') throw httpError(400, 'Give the content a title.');
    item.set(fields);
    await item.save();
    res.json(item);
  } catch (err) {
    next(err);
  }
};

exports.deleteContent = async (req, res, next) => {
  try {
    const item = await findItem(req.params.id);
    const removed = await Task.deleteMany({ contentId: item._id, status: 'pending' });
    await item.deleteOne();
    if (removed.deletedCount) await scheduleService.recalculateForToday();
    res.json({ status: 'deleted', tasksRemoved: removed.deletedCount });
  } catch (err) {
    next(err);
  }
};

// { brief, productIds, count, platform, startDate } -> saved 'planned' items.
exports.planContent = async (req, res, next) => {
  try {
    const { brief, productIds, count, platform, startDate } = req.body || {};
    if (!cleanString(brief)) throw httpError(400, 'Describe the campaign or goal first.');
    const ids = (Array.isArray(productIds) ? productIds : []).filter((id) => mongoose.isValidObjectId(id));
    const [products, profile] = await Promise.all([ids.length ? Product.find({ _id: { $in: ids } }) : [], getProfile()]);
    const planned = await planContent({ brief, count: Math.min(Number(count) || 3, MAX_ITEMS), platform, startDate, products, profile });
    if (!planned.length) throw httpError(502, "The AI didn't return a usable plan — try rewording the brief.");
    res.status(201).json(await ContentItem.insertMany(planned));
  } catch (err) {
    next(err);
  }
};

// (Re)writes the brief fields of one item; an idea becomes planned.
exports.writeBrief = async (req, res, next) => {
  try {
    const item = await findItem(req.params.id);
    const [product, profile] = await Promise.all([item.productId ? Product.findById(item.productId) : null, getProfile()]);
    item.set(await writeBrief({ item, product, profile }));
    if (item.status === 'idea') item.status = 'planned';
    await item.save();
    res.json(item);
  } catch (err) {
    next(err);
  }
};

// Production task for the existing planner; the item moves to
// ready_for_creation (a task finishing later marks it created).
exports.createTask = async (req, res, next) => {
  try {
    const item = await findItem(req.params.id);
    const { task, created } = await taskLinks.createContentTask(item);
    if (created) await scheduleService.recalculateForToday();
    res.status(created ? 201 : 200).json({ task, created, item });
  } catch (err) {
    next(err);
  }
};
