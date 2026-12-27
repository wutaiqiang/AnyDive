// Bounded page-source cache for browser prewarm. It fetches plain HTML (not
// the authenticated runtime DOM), keeps a compact text/link summary keyed by
// URL, and never lets a slow or broken page block the voice path.
const { normalizeUrl } = require("../browser-tabs");
const { abortable } = require("../visual-lanes");

const namedEntities = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
};

function decodeEntities(value) {
  return String(value || "").replace(
    /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi,
    (match, code) => {
      const lower = code.toLowerCase();
      if (lower.startsWith("#x")) {
        const point = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(point) && point > 0 && point <= 0x10ffff
          ? String.fromCodePoint(point)
          : match;
      }
      if (lower.startsWith("#")) {
        const point = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(point) && point > 0 && point <= 0x10ffff
          ? String.fromCodePoint(point)
          : match;
      }
      return Object.hasOwn(namedEntities, lower) ? namedEntities[lower] : match;
    },
  );
}

function collapse(value) {
  return String(value || "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function plain(value) {
  return collapse(
    decodeEntities(String(value || "").replace(/<[^>]*>/gu, " ")),
  );
}

function attributes(tag) {
  const result = {};
  const source = String(tag || "");
  const pattern =
    /\b([a-z][a-z0-9:_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/giu;
  for (const match of source.matchAll(pattern)) {
    const key = match[1].toLowerCase();
    if (!Object.hasOwn(result, key))
      result[key] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return result;
}

function metaContent(html, names) {
  for (const tag of html.match(/<meta\b[^>]*>/giu) || []) {
    const attrs = attributes(tag);
    const key = String(attrs.name || attrs.property || "").toLowerCase();
    if (names.includes(key) && attrs.content)
      return collapse(attrs.content).slice(0, 500);
  }
  return "";
}

function extractLinks(html, baseUrl, limit) {
  const seen = new Set();
  const links = [];
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/giu)) {
    const attrs = attributes(match[1]);
    if (!attrs.href) continue;
    let url;
    try {
      url = new URL(attrs.href, baseUrl);
    } catch {
      continue;
    }
    if (!["http:", "https:"].includes(url.protocol)) continue;
    url.hash = "";
    const href = url.href.slice(0, 260);
    const text =
      plain(match[2]).slice(0, 120) ||
      collapse(decodeEntities(attrs["aria-label"] || attrs.title || "")).slice(
        0,
        120,
      );
    if (!text) continue;
    const key = text + "\n" + href;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ text, href });
    if (links.length >= limit) break;
  }
  return links;
}

function parsePage(
  html,
  url,
  { maxText = 3200, maxLinks = 24, maxHeadings = 16 } = {},
) {
  const source = String(html || "").slice(0, 1_200_000);
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/iu.exec(source);
  const metaTitle = metaContent(source, ["og:title", "twitter:title"]);
  const title =
    plain(titleMatch?.[1] || "").slice(0, 240) || metaTitle.slice(0, 240);
  const description = metaContent(source, [
    "description",
    "og:description",
    "twitter:description",
  ]).slice(0, 500);

  const headings = [];
  const headingSeen = new Set();
  for (const match of source.matchAll(
    /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1\s*>/giu,
  )) {
    const text = plain(match[2]).slice(0, 160);
    if (!text || headingSeen.has(text)) continue;
    headingSeen.add(text);
    headings.push(text);
    if (headings.length >= maxHeadings) break;
  }

  const links = extractLinks(source, url, maxLinks);
  const body = source
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/giu, " ")
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(
      /<(script|style|noscript|template|svg|canvas|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/giu,
      " ",
    );
  const fullText = plain(body);
  const text = fullText.slice(0, maxText);
  // Keep a larger bounded source for explicit readings, not for every plan.
  // This is public HTML, NOT the authenticated DOM or guaranteed full article.
  const article = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/iu.exec(body);
  const readingText = plain(article?.[2] || body);
  const reading = {
    text: readingText.slice(0, 6000),
    truncated:
      readingText.length > 6000 || String(html || "").length > source.length,
    textScope: article ? "article-or-main-source" : "page-source",
  };
  return {
    url,
    title,
    description,
    headings,
    links,
    text,
    reading,
    truncated: fullText.length > text.length,
    sourceChars: source.length,
  };
}

class WebDigest {
  constructor({
    fetchHtml = null,
    clock = () => Date.now(),
    maxAge = 45000,
    maxEntries = 4,
    retryAfter = 15000,
  } = {}) {
    this.fetchHtml = fetchHtml;
    this.clock = clock;
    this.maxAge = maxAge;
    this.maxEntries = maxEntries;
    this.retryAfter = retryAfter;
    this.cache = new Map();
    this.pending = new Map();
    this.failures = new Map();
    this.lastError = "";
    this.generation = 0;
  }
  get(url, { maxAge = this.maxAge } = {}) {
    const normalized = normalizeUrl(url);
    if (!normalized) return null;
    const entry = this.cache.get(normalized);
    if (!entry) return null;
    if (this.clock() - entry.at > maxAge) {
      this.cache.delete(normalized);
      return null;
    }
    return entry.page;
  }
  latest({ maxAge = this.maxAge } = {}) {
    let best = null;
    const now = this.clock();
    for (const [url, entry] of [...this.cache]) {
      if (now - entry.at > maxAge) {
        this.cache.delete(url);
        continue;
      }
      if (!best || entry.at > best.at) best = entry;
    }
    return best?.page || null;
  }
  async prefetch(url, { signal, force = false, maxAge = this.maxAge } = {}) {
    if (signal?.aborted) return null;
    const normalized = normalizeUrl(url);
    if (!normalized || typeof this.fetchHtml !== "function") return null;
    const cached = this.get(normalized, { maxAge });
    if (cached && !force) return cached;
    let entry = this.pending.get(normalized);
    if (!entry) {
      const failure = this.failures.get(normalized);
      if (!force && failure && this.clock() - failure.at < this.retryAfter)
        return null;
      if (this.pending.size >= this.maxEntries) return null;
      const generation = this.generation;
      entry = { controller: new AbortController(), readers: new Set() };
      const current = entry.controller.signal;
      const valid = () => !current.aborted && generation === this.generation;
      const fail = (error = "") => {
        if (!valid()) return;
        this.lastError = String(error?.message || error);
        this.failures.set(normalized, { at: this.clock() });
        while (this.failures.size > this.maxEntries * 4)
          this.failures.delete(this.failures.keys().next().value);
      };
      this.pending.set(normalized, entry);
      entry.promise = (async () => {
        try {
          const result = await abortable(
            this.fetchHtml(normalized, { signal: current }),
            current,
          );
          if (!valid()) return null;
          const html = typeof result === "string" ? result : result?.html;
          if (typeof html !== "string" || !html.trim()) {
            fail();
            return null;
          }
          const page = parsePage(
            html,
            normalizeUrl(result?.url || normalized) || normalized,
          );
          // Time belongs to cache metadata, not the stable planner prefix.
          this.cache.delete(normalized);
          this.cache.set(normalized, { at: this.clock(), page });
          while (this.cache.size > this.maxEntries)
            this.cache.delete(this.cache.keys().next().value);
          this.failures.delete(normalized);
          this.lastError = "";
          return page;
        } catch (error) {
          fail(error);
          return null;
        } finally {
          if (this.pending.get(normalized) === entry)
            this.pending.delete(normalized);
        }
      })();
    }
    // Callers share one fetch, not its cancellation ownership. Closing one
    // observer may not abort another foreground reader of the same page.
    const reader = {};
    entry.readers.add(reader);
    try {
      return await abortable(entry.promise, signal);
    } catch {
      return null;
    } finally {
      entry.readers.delete(reader);
      if (!entry.readers.size && this.pending.get(normalized) === entry) {
        this.pending.delete(normalized);
        entry.controller.abort();
      }
    }
  }
  reset() {
    this.generation++;
    for (const entry of this.pending.values()) entry.controller.abort();
    this.cache.clear();
    this.pending.clear();
    this.failures.clear();
    this.lastError = "";
  }
}

module.exports = {
  WebDigest,
  parsePage,
  decodeEntities,
  normalizeUrl,
};
