// Fixed, explicitly requested data collection. Unlike the resident reference
// reader this retains full links; never evaluates model code or selectors.
function collectTaskPage(kind, limit) {
  if (!/^https?:$/.test(location.protocol) || !document.body) return "";
  const started = performance.now();
  const forbidden =
    "script,style,noscript,template,svg,canvas,iframe,object,input,textarea,select,[contenteditable]:not([contenteditable='false']),[hidden],[aria-hidden='true']";
  const clean = (s, n) =>
    String(s || "")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, n);
  const fullUrl = (raw) => {
    try {
      if (typeof raw !== "string" || !raw || raw.length > 4096) return "";
      const u = new URL(raw, location.href);
      return /^https?:$/u.test(u.protocol) &&
        !u.username &&
        !u.password &&
        u.href.length <= 4096
        ? u.href
        : "";
    } catch {
      return "";
    }
  };
  const rendered = (el) => {
    if (!el || !el.getClientRects().length) return false;
    let depth = 0;
    for (let p = el; p; p = p.parentElement) {
      if (++depth > 64 || p.matches(forbidden)) return false;
      const s = getComputedStyle(p);
      if (
        s.display === "none" ||
        s.visibility !== "visible" ||
        Number(s.opacity) === 0
      )
        return false;
    }
    return true;
  };
  const walker = (root, what) =>
    document.createTreeWalker(root, what, {
      acceptNode: (node) =>
        node.nodeType === Node.ELEMENT_NODE && node.matches(forbidden)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
  const label = (el) => {
    const named = el.getAttribute("aria-label") || el.getAttribute("title");
    if (named) return clean(named, 480);
    const w = walker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    const parts = [];
    let seen = 0;
    for (
      let n;
      (n = w.nextNode()) && ++seen <= 96 && performance.now() - started < 100;
    ) {
      if (n.nodeType === Node.TEXT_NODE && rendered(n.parentElement))
        parts.push(n.nodeValue);
    }
    return clean(parts.join(" "), 480);
  };
  const timeEvidence = (el) => {
    // Raw visible source evidence only: a nearby time may be an update or
    // event time, not publication time. Never infer recency or list sorting.
    const scope = el.closest("article,li") || el;
    const times = Array.from(scope.querySelectorAll("time")).filter(rendered);
    if (times.length !== 1) return undefined;
    const text = label(times[0]).slice(0, 200);
    if (!text) return undefined;
    return { text, datetime: clean(times[0].getAttribute("datetime"), 100) };
  };
  const records = [],
    parts = [],
    urls = new Set();
  let truncated = false,
    reason = "",
    chars = 0,
    visited = 0;
  const w = walker(
    document.body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  for (let node; (node = w.nextNode());) {
    if (++visited > 6000 || performance.now() - started >= 100) {
      truncated = true;
      reason = "scan-budget";
      break;
    }
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (!rendered(el)) continue;
    if (
      kind === "links" &&
      node.nodeType === Node.ELEMENT_NODE &&
      node.matches("a[href]")
    ) {
      const url = fullUrl(node.getAttribute("href"));
      const title = label(node);
      if (!url || !title || urls.has(url)) continue;
      if (records.length >= limit) {
        truncated = true;
        reason = "item-limit";
        break;
      }
      urls.add(url);
      const time = timeEvidence(node);
      records.push({
        title,
        url,
        position: records.length + 1,
        ...(time && { timeEvidence: time }),
      });
    } else if (kind === "page" && node.nodeType === Node.TEXT_NODE) {
      const text = clean(node.nodeValue, 10001);
      if (!text) continue;
      if (chars + text.length + 1 > 10000) {
        parts.push(text.slice(0, Math.max(0, 10000 - chars)));
        truncated = true;
        reason = "text-limit";
        break;
      }
      parts.push(text);
      chars += text.length + 1;
    }
  }
  const url = fullUrl(location.href);
  if (!url) return "";
  if (kind === "page")
    records.push({
      title: clean(document.title, 480),
      url,
      text: parts.join(" "),
    });
  return JSON.stringify({
    version: 1,
    kind,
    url,
    documentRevision: performance.timeOrigin,
    records,
    coverage: {
      scope: "loaded-top-document",
      truncated,
      reason,
      omittedFrames: document.querySelectorAll("iframe,frame").length,
      ordering: "document-order-not-publication-order",
    },
  });
}

function parseCollection(raw, kind, limit) {
  if (typeof raw !== "string" || raw.length > 180000) return null;
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  const url = (s) => {
    if (typeof s !== "string" || s.length > 4096) return false;
    try {
      const u = new URL(s);
      return /^https?:$/u.test(u.protocol) && !u.username && !u.password;
    } catch {
      return false;
    }
  };
  if (
    v?.version !== 1 ||
    v.kind !== kind ||
    !url(v.url) ||
    !Number.isFinite(v.documentRevision) ||
    v.documentRevision < 0 ||
    !Array.isArray(v.records) ||
    v.records.length > (kind === "page" ? 1 : limit) ||
    v.coverage?.scope !== "loaded-top-document" ||
    typeof v.coverage.truncated !== "boolean" ||
    !["", "scan-budget", "item-limit", "text-limit"].includes(
      v.coverage.reason,
    ) ||
    !Number.isSafeInteger(v.coverage.omittedFrames) ||
    v.coverage.omittedFrames < 0
  )
    return null;
  if (
    v.records.some(
      (r) =>
        !r ||
        typeof r.title !== "string" ||
        r.title.length > 480 ||
        !url(r.url) ||
        (r.position != null &&
          (!Number.isSafeInteger(r.position) ||
            r.position < 1 ||
            r.position > limit)) ||
        (r.timeEvidence != null &&
          (typeof r.timeEvidence.text !== "string" ||
            !r.timeEvidence.text.trim() ||
            r.timeEvidence.text.length > 200 ||
            typeof r.timeEvidence.datetime !== "string" ||
            r.timeEvidence.datetime.length > 100)) ||
        (kind === "page" &&
          (r.url !== v.url ||
            typeof r.text !== "string" ||
            r.text.length > 10000)),
    )
  )
    return null;
  return {
    url: v.url,
    documentRevision: v.documentRevision,
    records: v.records.map(({ title, url, text, position, timeEvidence }) => ({
      title,
      url,
      ...(kind === "page" && { text }),
      ...(kind === "links" && Number.isSafeInteger(position) && { position }),
      ...(kind === "links" &&
        timeEvidence && {
          timeEvidence: {
            text: timeEvidence.text,
            datetime: timeEvidence.datetime,
          },
        }),
    })),
    coverage: {
      scope: v.coverage.scope,
      truncated: v.coverage.truncated,
      reason: v.coverage.reason,
      omittedFrames: v.coverage.omittedFrames,
      ordering: "document-order-not-publication-order",
    },
  };
}
module.exports = { collectTaskPage, parseCollection };
