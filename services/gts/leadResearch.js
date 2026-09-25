// Lead research without a search API: the user pastes search results / a
// directory page (plus the link it came from), or just a few links, and the
// AI turns that text into structured lead candidates.
//
// The free models behind the router have no web access and will happily
// invent plausible academies, phone numbers and websites -- so nothing the
// AI returns is trusted:
//   - a candidate is kept only if its name actually appears in the source;
//   - every phone / email / link is kept only if it appears in that source;
//   - every candidate carries the page it came from (sourceUrl);
//   - likely duplicates of existing leads are flagged.
// Candidates are returned for review; nothing is saved here.

const dns = require('dns').promises;
const net = require('net');
const { askJson } = require('./ai');
const { profileSummary } = require('./businessContext');
const {
  httpError,
  cleanString,
  cleanText,
  cleanUrl,
  cleanEmail,
  cleanPhone,
  normalizeKey,
  pickEnum,
} = require('./sanitize');

const MAX_URLS = 5;
const MAX_PAGE_BYTES = 1.5 * 1024 * 1024;
const MAX_PAGE_CHARS = 8000;
const MAX_PASTE_CHARS = 20000;
const FETCH_TIMEOUT_MS = 10000;
const MAX_CANDIDATES = 30;

const URL_PATTERN = /https?:\/\/[^\s<>"'`)\]]+/gi;

function findUrls(text) {
  return [...new Set((text.match(URL_PATTERN) || []).map((u) => u.replace(/[.,;:!?]+$/, '')))];
}

// Pasted text that is basically just links -> fetch those pages. Anything
// with real content in it is used as-is.
function isMostlyLinks(text, urls) {
  if (!urls.length) return false;
  const rest = urls.reduce((t, u) => t.split(u).join(' '), text).replace(/\s+/g, ' ').trim();
  return rest.length < 120;
}

// ---------- fetching (public web pages only) ----------

function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

// The backend fetches what it's given, so it must never be pointed at its
// own network (localhost, cloud metadata, private ranges) -- checked on
// every redirect hop too.
async function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('not a valid link');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('only http(s) links can be read');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addresses.length) throw new Error("that site couldn't be found");
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new Error('that address is not a public website');
  return url;
}

async function readCapped(res, maxBytes) {
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size >= maxBytes) {
      await reader.cancel();
      break;
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)));
}

function htmlToText(html) {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|head|template)\b[\s\S]*?<\/\1>/gi, ' ')
    // Keep absolute link targets: websites, tel: and mailto: links are often
    // the only place a contact detail appears on the page.
    .replace(/<a\s[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (m, href, inner) =>
      /^(https?:|tel:|mailto:)/i.test(href) ? `${inner} (${href}) ` : inner
    )
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(text).replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, MAX_PAGE_CHARS);
}

async function fetchPage(rawUrl) {
  let url = await assertPublicUrl(rawUrl);
  for (let hop = 0; hop < 4; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; VarshaAssistant/1.0)', Accept: 'text/html,text/plain' },
      });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        url = await assertPublicUrl(new URL(location, url).toString());
        continue;
      }
      if (!res.ok) throw new Error(`the site answered ${res.status}`);
      const type = res.headers.get('content-type') || '';
      if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) throw new Error("that link isn't a web page");
      const body = await readCapped(res, MAX_PAGE_BYTES);
      return { url: url.toString(), text: /html/i.test(type) ? htmlToText(body) : cleanText(body, MAX_PAGE_CHARS) };
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('the site took too long to answer');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('too many redirects');
}

// Returns sources: [{ url, text, ok, error?, pasted? }]. Every usable source
// has a url, so every lead found in it can be traced back.
async function gatherSources({ text, sourceUrl }) {
  const pasted = cleanText(text, MAX_PASTE_CHARS);
  if (!pasted) throw httpError(400, 'Paste some search results, a directory page, or a few links first.');
  const urls = findUrls(pasted);

  if (isMostlyLinks(pasted, urls)) {
    const sources = [];
    for (const url of urls.slice(0, MAX_URLS)) {
      try {
        const page = await fetchPage(url);
        sources.push({ ...page, ok: Boolean(page.text) });
      } catch (err) {
        sources.push({ url, ok: false, error: err.message });
      }
    }
    return sources;
  }

  const pageUrl = cleanUrl(sourceUrl);
  if (!pageUrl) {
    throw httpError(400, 'Add the link of the page you copied this from, so every lead can be traced back to it.');
  }
  return [{ url: pageUrl, text: pasted, ok: true, pasted: true }];
}

// ---------- extraction ----------

const EXTRACT_PROMPT = `You extract sales leads for a custom sportswear business from web page text.
A lead is an organization that could order team kits or jerseys: a sports team, club, academy, school or college sports department, league or tournament organizer, corporate sports team, or gym.

Strict rules:
- Only list organizations that are explicitly named in the SOURCE TEXT below. Never add one from your own knowledge, and never guess one that "probably exists".
- Copy every value exactly as it appears in the text: names, phone numbers, emails, links. If a value is not in the text, use null. Never construct an email address or website from a name.
- "source" is the number of the [Source N] block the organization appears in.
- Skip entries that are clearly not buyers: news sites, the directory itself, sportswear shops or manufacturers (competitors), individual players.
- "fit" is "high", "medium" or "low": how well it matches the business profile and the requested sport and location. "fitReason" is one short sentence explaining it.

Respond with ONLY a JSON array, no prose, no markdown:
[{"name": "...", "contactPerson": null, "sport": null, "location": null, "phone": null, "email": null, "website": null, "socialLinks": [], "source": 1, "fit": "medium", "fitReason": "..."}]
Return [] if the text names no suitable organization. At most ${MAX_CANDIDATES} entries.`;

function buildExtractPrompt(sources, { sport, location, profile }) {
  const wanted = [sport && `sport: ${sport}`, location && `location: ${location}`].filter(Boolean).join(', ');
  const blocks = sources.map((s, i) => `[Source ${i + 1}] ${s.url}\n${s.text}`).join('\n\n');
  return `BUSINESS PROFILE\n${profileSummary(profile)}\n\nLOOKING FOR: ${wanted || 'any sport, any location'}\n\nSOURCE TEXT\n${blocks}`;
}

// ---------- validation ----------

const digits = (s) => String(s || '').replace(/\D/g, '');
const lastDigits = (s) => digits(s).slice(-8);

// host + path, no scheme/www/trailing slash: how a link is matched against
// page text, where it may appear with or without "https://www.".
function linkKey(url) {
  try {
    const u = new URL(url);
    return (u.host.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '')).toLowerCase();
  } catch {
    return '';
  }
}

// `key` is space-padded so a name only matches as whole words. Phone runs
// never cross a line break -- "...22233.\n2. Next club" must not merge the
// number with the next list item's "2".
function sourceFacts(text) {
  const lower = text.toLowerCase();
  return {
    key: ` ${normalizeKey(text)} `,
    lower,
    phones: (text.match(/\+?\d[\d \t().-]{5,}\d/g) || []).map(digits).filter((d) => d.length >= 6),
  };
}

// A phone counts as on the page when its last 8 digits appear inside one of
// the page's number runs (so "+91 98111 22233" matches "98111-22233").
function phoneOnPage(phone, fact) {
  const tail = lastDigits(phone);
  return fact.phones.some((run) => run.includes(tail));
}

function findDuplicate(candidate, existing) {
  const name = normalizeKey(candidate.name);
  const site = candidate.website ? linkKey(candidate.website).split('/')[0] : '';
  const phone = candidate.phone ? lastDigits(candidate.phone) : '';
  return (
    existing.find(
      (lead) =>
        normalizeKey(lead.name) === name ||
        (site && lead.website && linkKey(lead.website).split('/')[0] === site) ||
        (phone && lead.phone && lastDigits(lead.phone) === phone)
    ) || null
  );
}

// raw: the AI's array. existingLeads: [{ _id, name, website, phone }].
function validateCandidates(raw, sources, existingLeads, { sport = '' } = {}) {
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.leads) ? raw.leads : [];
  const facts = sources.map((s) => (s.ok ? sourceFacts(s.text) : null));
  const candidates = [];
  const dropped = [];

  for (const item of list.slice(0, MAX_CANDIDATES * 2)) {
    if (!item || typeof item !== 'object') continue;
    const name = cleanString(item.name, 150);
    if (!name) continue;
    const nameKey = normalizeKey(name);

    // Prefer the source the AI named; fall back to any source that has it.
    const hasName = (f) => f && f.key.includes(` ${nameKey} `);
    let index = Number(item.source) - 1;
    if (!hasName(facts[index])) index = facts.findIndex(hasName);
    if (index < 0 || !nameKey) {
      dropped.push({ name, reason: 'not found in the source text' });
      continue;
    }
    const source = sources[index];
    const fact = facts[index];
    const warnings = [];

    let phone = cleanPhone(item.phone);
    if (phone && !phoneOnPage(phone, fact)) {
      warnings.push(`Phone ${phone} isn't on the page — removed.`);
      phone = '';
    }
    let email = cleanEmail(item.email);
    if (email && !fact.lower.includes(email)) {
      warnings.push(`Email ${email} isn't on the page — removed.`);
      email = '';
    }
    const onPage = (url) => {
      const key = linkKey(url);
      return key && fact.lower.includes(key);
    };
    let website = cleanUrl(item.website);
    if (website && !onPage(website)) {
      warnings.push(`Website ${website} isn't on the page — removed.`);
      website = '';
    }
    const rawSocial = Array.isArray(item.socialLinks) ? item.socialLinks : [];
    const socialLinks = rawSocial.map(cleanUrl).filter((u) => u && onPage(u)).slice(0, 5);
    if (socialLinks.length < rawSocial.filter(Boolean).length) warnings.push("Social links that aren't on the page were removed.");

    const candidate = {
      name,
      contactPerson: cleanString(item.contactPerson, 120),
      sport: cleanString(item.sport, 60) || cleanString(sport, 60),
      location: cleanString(item.location, 120),
      phone,
      email,
      website,
      socialLinks,
      sourceUrl: source.url,
      fit: pickEnum(item.fit, ['high', 'medium', 'low'], 'medium'),
      fitReason: cleanString(item.fitReason, 240),
      warnings,
      duplicateOf: null,
    };
    if (!phone && !email && !website && !socialLinks.length) warnings.push('No contact details on the page — you will need to find them.');

    const earlier = findDuplicate(candidate, candidates);
    if (earlier) continue; // the same organization listed twice in this batch
    const dup = findDuplicate(candidate, existingLeads);
    if (dup) candidate.duplicateOf = { _id: dup._id, name: dup.name };
    candidates.push(candidate);
    if (candidates.length >= MAX_CANDIDATES) break;
  }

  return { candidates, dropped };
}

async function researchLeads({ text, sourceUrl, sport, location, profile, existingLeads }) {
  const sources = await gatherSources({ text, sourceUrl });
  const usable = sources.filter((s) => s.ok);
  const sourceReport = sources.map((s) => ({ url: s.url, ok: s.ok, error: s.error || null, chars: s.text ? s.text.length : 0 }));
  if (!usable.length) return { candidates: [], dropped: [], sources: sourceReport };

  const raw = await askJson(EXTRACT_PROMPT, buildExtractPrompt(usable, { sport, location, profile }), 'leadExtract');
  const { candidates, dropped } = validateCandidates(raw, usable, existingLeads, { sport });
  return { candidates, dropped, sources: sourceReport };
}

module.exports = {
  researchLeads,
  // exported for tests
  validateCandidates,
  gatherSources,
  htmlToText,
  isPrivateAddress,
  assertPublicUrl,
  findDuplicate,
  isMostlyLinks,
  findUrls,
};
