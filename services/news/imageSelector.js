// 0-1 image per story: the feed's own image when it has one, otherwise the
// article page's og:image. Only run for stories that are actually shown, so
// the pipeline never fetches pages for discarded ones.

const PAGE_TIMEOUT_MS = 8000;
const MAX_HTML_BYTES = 300000;

const BAD_IMAGE = /(logo|icon|avatar|sprite|placeholder|default[-_]?image|blank|pixel|1x1)/i;

function isUsable(url) {
  return typeof url === 'string' && /^https:\/\//.test(url) && !BAD_IMAGE.test(url);
}

async function fetchOgImage(articleUrl) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PAGE_TIMEOUT_MS);
  try {
    const res = await fetch(articleUrl, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (VarshaAI personal news reader)' },
    });
    if (!res.ok) return null;
    const html = (await res.text()).slice(0, MAX_HTML_BYTES);
    const m =
      /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i.exec(html) ||
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html) ||
      /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i.exec(html);
    return m ? m[1].replace(/&amp;/g, '&') : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// BBC feeds link a 240px thumbnail; the same image server serves larger
// sizes by path, which keeps cards sharp on phones where images go full-width.
function upgradeResolution(url) {
  return url.replace(/(ichef\.bbci\.co\.uk\/ace\/standard\/)\d+\//, '$1800/');
}

async function selectImages(article) {
  if (isUsable(article.feedImageUrl)) return [upgradeResolution(article.feedImageUrl)];
  const og = await fetchOgImage(article.link);
  return isUsable(og) ? [og] : [];
}

module.exports = { selectImages, upgradeResolution };
