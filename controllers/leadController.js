const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const Task = require('../models/Task');
const scheduleService = require('../services/planner/scheduleService');
const taskLinks = require('../services/gts/taskLinks');
const { researchLeads, findDuplicate } = require('../services/gts/leadResearch');
const { getProfile } = require('../services/gts/businessContext');
const {
  httpError,
  cleanString,
  cleanText,
  cleanUrl,
  cleanSocialLinks,
  cleanEmail,
  cleanPhone,
  isDateString,
} = require('../services/gts/sanitize');
const { todayDateString, shiftDateString } = require('../utils/today');

const { LEAD_STATUSES, LEAD_PRIORITIES, OPEN_LEAD_STATUSES } = Lead;
const CLOSED = ['won', 'lost'];
// First contact for freshly researched leads: best fits first, spread over
// three days so a batch doesn't flood one day's plan.
const FIRST_CONTACT_OFFSET = { high: 0, medium: 1, low: 2 };

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// '' stays '' (clearing a field); anything else must be valid.
function checked(value, clean, message) {
  const raw = cleanString(value, 500);
  if (!raw) return '';
  const result = clean(raw);
  if (!result) throw httpError(400, message);
  return result;
}

// Only the fields present in `body`. Shared by create, update and bulk save.
function leadFields(body) {
  const f = {};
  for (const [key, max] of Object.entries({ name: 150, contactPerson: 120, sport: 60, location: 120 })) {
    if (body[key] !== undefined) f[key] = cleanString(body[key], max);
  }
  if (body.phone !== undefined) f.phone = checked(body.phone, cleanPhone, "That phone number doesn't look right.");
  if (body.email !== undefined) f.email = checked(body.email, cleanEmail, "That email address doesn't look right.");
  if (body.website !== undefined) f.website = checked(body.website, cleanUrl, "That website link doesn't look right.");
  if (body.socialLinks !== undefined) f.socialLinks = cleanSocialLinks(body.socialLinks);
  if (body.notes !== undefined) f.notes = cleanText(body.notes, 3000);
  if (body.status !== undefined) {
    if (!LEAD_STATUSES.includes(body.status)) throw httpError(400, `Status must be one of: ${LEAD_STATUSES.join(', ')}.`);
    f.status = body.status;
  }
  if (body.priority !== undefined) {
    if (!LEAD_PRIORITIES.includes(body.priority)) throw httpError(400, `Priority must be one of: ${LEAD_PRIORITIES.join(', ')}.`);
    f.priority = body.priority;
  }
  if (body.dealValue !== undefined) {
    if (body.dealValue === null || body.dealValue === '') f.dealValue = null;
    else {
      const n = Number(body.dealValue);
      if (!Number.isFinite(n) || n < 0) throw httpError(400, 'Deal value must be a positive number.');
      f.dealValue = n;
    }
  }
  return f;
}

async function findLead(id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Lead not found');
  const lead = await Lead.findById(id);
  if (!lead) throw httpError(404, 'Lead not found');
  return lead;
}

exports.listLeads = async (req, res, next) => {
  try {
    const { status, q } = req.query;
    const filter = {};
    if (status === 'open') filter.status = { $in: OPEN_LEAD_STATUSES };
    else if (LEAD_STATUSES.includes(status)) filter.status = status;
    const search = cleanString(q, 100);
    if (search) {
      const re = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ name: re }, { location: re }, { sport: re }, { contactPerson: re }];
    }
    res.json(await Lead.find(filter).sort({ updatedAt: -1 }).limit(500));
  } catch (err) {
    next(err);
  }
};

// The lead plus its linked tasks (follow-up history).
exports.getLead = async (req, res, next) => {
  try {
    const lead = await findLead(req.params.id);
    const tasks = await Task.find({ leadId: lead._id }, 'title status deadline updatedAt').sort({ createdAt: -1 }).limit(20);
    res.json({ ...lead.toObject(), tasks });
  } catch (err) {
    next(err);
  }
};

// A likely duplicate is refused with 409 (and the match) unless `force`.
// `followUpOn: 'YYYY-MM-DD'` also schedules the first contact.
exports.createLead = async (req, res, next) => {
  try {
    const fields = leadFields(req.body || {});
    if (!fields.name) throw httpError(400, 'Give the lead a name.');
    if (!req.body.force) {
      const dup = findDuplicate(fields, await Lead.find({}, 'name website phone'));
      if (dup) return res.status(409).json({ error: `"${dup.name}" is already in your leads.`, duplicateOf: { _id: dup._id, name: dup.name } });
    }
    const lead = await Lead.create({ ...fields, source: 'manual' });
    if (isDateString(req.body.followUpOn) && !CLOSED.includes(lead.status)) {
      await taskLinks.scheduleFollowUp(lead, req.body.followUpOn);
      await scheduleService.recalculateForToday();
    }
    res.status(201).json(await Lead.findById(lead._id));
  } catch (err) {
    next(err);
  }
};

// `logContact: true` records a contact made outside a task (a call you just
// took): lastContactedAt = now, and a new lead becomes contacted.
exports.updateLead = async (req, res, next) => {
  try {
    const lead = await findLead(req.params.id);
    const wasOpen = !CLOSED.includes(lead.status);
    Object.assign(lead, leadFields(req.body || {}));
    if (req.body.logContact) {
      lead.lastContactedAt = new Date();
      if (lead.status === 'new') lead.status = 'contacted';
    }
    await lead.save();

    if (wasOpen && CLOSED.includes(lead.status)) {
      if (await taskLinks.closeLeadFollowUps(lead._id)) await scheduleService.recalculateForToday();
    } else {
      await taskLinks.refreshFollowUpTask(lead);
    }
    res.json(await Lead.findById(lead._id));
  } catch (err) {
    next(err);
  }
};

// Pending follow-ups die with the lead; finished ones stay as history.
exports.deleteLead = async (req, res, next) => {
  try {
    const lead = await findLead(req.params.id);
    const removed = await Task.deleteMany({ leadId: lead._id, status: 'pending' });
    await lead.deleteOne();
    if (removed.deletedCount) await scheduleService.recalculateForToday();
    res.json({ status: 'deleted', tasksRemoved: removed.deletedCount });
  } catch (err) {
    next(err);
  }
};

// { date: 'YYYY-MM-DD' } or nothing = today + the profile's follow-up gap.
exports.scheduleFollowUp = async (req, res, next) => {
  try {
    const lead = await findLead(req.params.id);
    if (CLOSED.includes(lead.status)) throw httpError(400, `This lead is ${lead.status} — reopen it before scheduling a follow-up.`);
    let date = req.body && req.body.date;
    if (!isDateString(date)) {
      const { followUpDays } = await getProfile();
      date = shiftDateString(todayDateString(), followUpDays || 3);
    }
    const task = await taskLinks.scheduleFollowUp(lead, date);
    await scheduleService.recalculateForToday();
    res.json({ lead: await Lead.findById(lead._id), task });
  } catch (err) {
    next(err);
  }
};

// Research step 1: pasted text / links -> candidates for review. Nothing saved.
exports.extractLeads = async (req, res, next) => {
  try {
    const { text, sourceUrl, sport, location } = req.body || {};
    const [profile, existingLeads] = await Promise.all([getProfile(), Lead.find({}, 'name website phone')]);
    const result = await researchLeads({
      text,
      sourceUrl,
      sport: cleanString(sport, 60),
      location: cleanString(location, 120),
      profile,
      existingLeads,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
};

// Research step 2: save the candidates the user kept. Re-validated here --
// the request could come from anywhere, not just the review screen.
exports.bulkCreate = async (req, res, next) => {
  try {
    const { leads, createTasks } = req.body || {};
    if (!Array.isArray(leads) || !leads.length) throw httpError(400, 'No leads to save.');
    const known = (await Lead.find({}, 'name website phone')).map((l) => l.toObject());
    const created = [];
    const skipped = [];
    const today = todayDateString();

    for (const item of leads.slice(0, 50)) {
      const name = cleanString(item && item.name, 150) || '(unnamed)';
      try {
        const fields = leadFields({
          name: item.name,
          contactPerson: item.contactPerson,
          sport: item.sport,
          location: item.location,
          phone: item.phone,
          email: item.email,
          website: item.website,
          socialLinks: item.socialLinks,
          notes: item.fitReason ? `Fit: ${item.fitReason}` : undefined,
          priority: LEAD_PRIORITIES.includes(item.fit) ? item.fit : 'medium',
        });
        const sourceUrl = cleanUrl(item.sourceUrl);
        if (!fields.name) throw new Error('missing a name');
        if (!sourceUrl) throw new Error('missing the page it was found on');
        const dup = findDuplicate(fields, known);
        if (dup && !item.allowDuplicate) throw new Error(`already in your leads as "${dup.name}"`);

        const lead = await Lead.create({ ...fields, source: 'research', sourceUrl });
        known.push(lead.toObject());
        if (createTasks) await taskLinks.scheduleFollowUp(lead, shiftDateString(today, FIRST_CONTACT_OFFSET[lead.priority] ?? 1));
        created.push(await Lead.findById(lead._id));
      } catch (err) {
        skipped.push({ name, reason: err.message });
      }
    }
    if (createTasks && created.length) await scheduleService.recalculateForToday();
    res.status(201).json({ created, skipped });
  } catch (err) {
    next(err);
  }
};
