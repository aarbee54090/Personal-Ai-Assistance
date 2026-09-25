// Where GTS stands right now -- sales pipeline, content pipeline, product
// SEO -- computed from the records, never by AI. One source for both the
// GTS Dashboard and the chat assistant's GTS context, so they always agree.

const Lead = require('../../models/Lead');
const ContentItem = require('../../models/ContentItem');
const Product = require('../../models/Product');
const { LEAD_STAGES, LEAD_STATUSES, OPEN_LEAD_STATUSES } = Lead;
const { CONTENT_STATUSES } = ContentItem;
const { seoCompleteness } = require('./seoService');
const { todayDateString, shiftDateString, localDateString, dueDateString } = require('../../utils/today');

const LIST_LIMIT = 6;
// The funnel's steps: leads -> contacted -> replied (an enquiry) -> quoted -> won (an order).
const FUNNEL = [
  ['new', 'Leads'],
  ['contacted', 'Contacted'],
  ['replied', 'Replied'],
  ['quoted', 'Quoted'],
  ['won', 'Won'],
];

function countBy(items, key, keys) {
  const counts = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const item of items) if (item[key] in counts) counts[item[key]] += 1;
  return counts;
}

// Furthest pipeline stage a lead ever reached (a lost lead keeps credit for
// how far it got before it was lost).
function furthestStage(lead) {
  const stages = [lead.status, ...(lead.statusHistory || []).map((h) => h.status)];
  return Math.max(0, ...stages.map((s) => LEAD_STAGES.indexOf(s)));
}

function salesSection(leads, today) {
  const open = leads.filter((l) => OPEN_LEAD_STATUSES.includes(l.status));
  const due = open
    .filter((l) => l.nextFollowUpAt && dueDateString(l.nextFollowUpAt) <= today)
    .sort((a, b) => a.nextFollowUpAt - b.nextFollowUpAt);
  const month = today.slice(0, 7);
  const wonThisMonth = leads.filter((l) => {
    if (l.status !== 'won') return false;
    const won = [...(l.statusHistory || [])].reverse().find((h) => h.status === 'won');
    return won && localDateString(won.at).slice(0, 7) === month;
  });
  const sum = (list) => list.reduce((s, l) => s + (l.dealValue || 0), 0);
  const reached = leads.map(furthestStage);

  return {
    total: leads.length,
    byStatus: countBy(leads, 'status', LEAD_STATUSES),
    followUpsDue: due.slice(0, LIST_LIMIT).map((l) => ({
      _id: l._id,
      name: l.name,
      status: l.status,
      nextFollowUpAt: l.nextFollowUpAt,
      overdue: dueDateString(l.nextFollowUpAt) < today,
    })),
    followUpsDueCount: due.length,
    unscheduledCount: open.filter((l) => !l.nextFollowUpAt).length,
    pipelineValue: sum(leads.filter((l) => ['quoted', 'negotiating'].includes(l.status))),
    wonThisMonth: { count: wonThisMonth.length, value: sum(wonThisMonth) },
    funnel: FUNNEL.map(([stage, label]) => ({
      stage,
      label,
      count: reached.filter((r) => r >= LEAD_STAGES.indexOf(stage)).length,
    })),
  };
}

// Unscheduled items sort after scheduled ones.
const whenOrLast = (date) => (date ? new Date(date).getTime() : Number.MAX_SAFE_INTEGER);

function contentSection(items, today) {
  const weekEnd = shiftDateString(today, 6);
  const dayOf = (d) => dueDateString(d);
  const light = (c) => ({ _id: c._id, title: c.title, format: c.format, platform: c.platform, status: c.status, scheduledFor: c.scheduledFor });
  const monthAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recentlyPublished = items.filter((c) => c.status === 'published' && c.updatedAt >= monthAgo);
  return {
    total: items.length,
    byStatus: countBy(items, 'status', CONTENT_STATUSES),
    readyForCreation: items
      .filter((c) => c.status === 'ready_for_creation')
      .sort((a, b) => whenOrLast(a.scheduledFor) - whenOrLast(b.scheduledFor))
      .slice(0, LIST_LIMIT)
      .map(light),
    upcoming: items
      .filter((c) => c.status !== 'published' && c.scheduledFor && dayOf(c.scheduledFor) >= today && dayOf(c.scheduledFor) <= weekEnd)
      .sort((a, b) => a.scheduledFor - b.scheduledFor)
      .slice(0, LIST_LIMIT)
      .map(light),
    publishedLast30Days: recentlyPublished.length,
    enquiriesLast30Days: recentlyPublished.reduce((s, c) => s + ((c.performance && c.performance.enquiries) || 0), 0),
  };
}

function seoSection(products) {
  const scored = products.map((p) => ({ product: p, ...seoCompleteness(p) }));
  return {
    total: products.length,
    averageScore: scored.length ? Math.round(scored.reduce((s, x) => s + x.score, 0) / scored.length) : null,
    incomplete: scored
      .filter((x) => x.score < 100)
      .sort((a, b) => a.score - b.score)
      .slice(0, LIST_LIMIT)
      .map((x) => ({ _id: x.product._id, name: x.product.name, score: x.score, missing: x.missing })),
    incompleteCount: scored.filter((x) => x.score < 100).length,
  };
}

async function buildGtsSnapshot() {
  const today = todayDateString();
  const [leads, content, products] = await Promise.all([
    Lead.find({}, 'name status priority nextFollowUpAt dealValue statusHistory'),
    ContentItem.find({}, 'title status format platform scheduledFor performance updatedAt'),
    Product.find({}),
  ]);
  return { sales: salesSection(leads, today), content: contentSection(content, today), seo: seoSection(products) };
}

// Compact text version for the chat assistant's context.
function snapshotSummary({ sales, content, seo }) {
  const statusLine = Object.entries(sales.byStatus)
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${s}`)
    .join(', ');
  const lines = [
    `Leads: ${sales.total}${statusLine ? ` (${statusLine})` : ''}. Pipeline value (quoted/negotiating): ${sales.pipelineValue}. Won this month: ${sales.wonThisMonth.count} (value ${sales.wonThisMonth.value}).`,
    sales.followUpsDue.length
      ? `Follow-ups due now: ${sales.followUpsDue.map((l) => `${l.name}${l.overdue ? ' (overdue)' : ''}`).join(', ')}${sales.followUpsDueCount > sales.followUpsDue.length ? ` and ${sales.followUpsDueCount - sales.followUpsDue.length} more` : ''}.`
      : 'No lead follow-ups due today.',
    sales.unscheduledCount ? `${sales.unscheduledCount} open lead(s) have no follow-up scheduled.` : null,
    `Content: ${content.total} item(s); ${content.byStatus.ready_for_creation} ready for creation, ${content.byStatus.planned} planned, ${content.byStatus.idea} ideas; ${content.publishedLast30Days} published in the last 30 days (${content.enquiriesLast30Days} enquiries).`,
    content.upcoming.length ? `Going out this week: ${content.upcoming.map((c) => `${c.title} (${dueDateString(c.scheduledFor)})`).join(', ')}.` : null,
    `Products: ${seo.total}${seo.averageScore != null ? `, average SEO completeness ${seo.averageScore}%` : ''}${seo.incomplete.length ? `; SEO incomplete: ${seo.incomplete.map((p) => `${p.name} ${p.score}%`).join(', ')}` : ''}.`,
  ];
  return lines.filter(Boolean).join('\n');
}

module.exports = { buildGtsSnapshot, snapshotSummary, furthestStage };
