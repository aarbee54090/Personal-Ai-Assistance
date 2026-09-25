// Input cleaning shared by the GTS controllers and AI services: trims, caps
// lengths, and drops anything that isn't the expected shape. AI output goes
// through exactly the same functions as form input -- neither is trusted.

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// One line: whitespace collapsed.
function cleanString(value, max = 300) {
  if (value == null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}

// Multi-line: keeps line breaks, collapses runs of blank lines.
function cleanText(value, max = 5000) {
  if (value == null) return '';
  return String(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

// Accepts an array or a comma/newline separated string; de-duplicates
// case-insensitively.
function cleanList(value, { maxItems = 20, maxLen = 120 } = {}) {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\n,]/) : [];
  const out = [];
  for (const item of items) {
    const s = cleanString(item, maxLen);
    if (s && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

// "abc.com" -> "https://abc.com/"; anything that isn't http(s) -> ''.
function cleanUrl(value) {
  let s = cleanString(value, 500);
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s) && /^[\w-]+(\.[\w-]+)+(\/|$)/.test(s)) s = `https://${s}`;
  try {
    const url = new URL(s);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
  } catch {
    return '';
  }
}

// Social profiles may be links or @handles.
function cleanSocialLinks(value) {
  return cleanList(value, { maxItems: 10, maxLen: 300 })
    .map((s) => (/^@[\w.]{1,60}$/.test(s) ? s : cleanUrl(s)))
    .filter(Boolean);
}

function cleanEmail(value) {
  const s = cleanString(value, 200).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? s : '';
}

function cleanPhone(value) {
  const s = cleanString(value, 40);
  return /^[+()\d\s./-]+$/.test(s) && s.replace(/\D/g, '').length >= 6 ? s : '';
}

function cleanNumber(value, { min = 0, max = 1e10 } = {}) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function cleanDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isDateString(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());
}

// "Ready for creation" / "ready-for-creation" -> "ready_for_creation".
function pickEnum(value, allowed, fallback) {
  const v = cleanString(value, 40).toLowerCase().replace(/[\s-]+/g, '_');
  return allowed.includes(v) ? v : fallback;
}

// Loose text comparison key: case, punctuation and spacing ignored, any
// script's letters kept (names may be in Devanagari).
function normalizeKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

module.exports = {
  httpError,
  cleanString,
  cleanText,
  cleanList,
  cleanUrl,
  cleanSocialLinks,
  cleanEmail,
  cleanPhone,
  cleanNumber,
  cleanDate,
  isDateString,
  pickEnum,
  normalizeKey,
};
