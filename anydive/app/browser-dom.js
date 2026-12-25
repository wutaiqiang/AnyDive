// Fixed read-only collector. Serialized into Chrome's current tab; never
// receives model code, selectors, or credentials. Its output is untrusted data.
function collectBrowserDom() {
  if (!/^https?:$/.test(location.protocol) || !document.body) return "";
  const started = performance.now();
  const clean = (s, n = 160) =>
    String(s || "")
      .slice(0, n * 4)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, n);
  const forbidden =
    "script,style,noscript,template,svg,canvas,iframe,object,input,textarea,select,[contenteditable]:not([contenteditable='false']),[hidden],[aria-hidden='true']";
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (
      r.width <= 0 ||
      r.height <= 0 ||
      r.bottom <= 0 ||
      r.right <= 0 ||
      r.top >= innerHeight ||
      r.left >= innerWidth
    )
      return false;
    let depth = 0;
    for (let p = el; p; p = p.parentElement) {
      if (
        ++depth > 64 ||
        performance.now() - started > 60 ||
        p.matches(forbidden)
      )
        return false;
      const style = getComputedStyle(p);
      if (
        style.display === "none" ||
        style.visibility !== "visible" ||
        Number(style.opacity) === 0
      )
        return false;
    }
    return true;
  };
  const safeUrl = (raw) => {
    if (typeof raw !== "string" || !raw || raw.length > 4096) return "";
    try {
      const u = new URL(raw, location.href);
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) return "";
      // Queries/fragments can contain login codes, search terms or tokens.
      return (u.origin + u.pathname).slice(0, 500);
    } catch {
      return "";
    }
  };
  const text = [],
    controls = [],
    headings = [];
  const directText = (node) => {
    let result = "",
      count = 0;
    for (const child of node.childNodes) {
      if (++count > 32 || result.length >= 160) break;
      if (child.nodeType === Node.TEXT_NODE)
        result += " " + clean(child.nodeValue);
    }
    return clean(result);
  };
  let chars = 0,
    visited = 0,
    truncated = false;
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE && node.matches(forbidden))
          return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );
  for (let node; (node = walker.nextNode());) {
    if (++visited > 2500 || performance.now() - started > 60 || chars >= 3200) {
      truncated = true;
      break;
    }
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (!visible(el)) continue;
    if (node.nodeType === Node.TEXT_NODE) {
      const s = clean(node.nodeValue, 3200 - chars);
      if (s) {
        text.push(s);
        chars += s.length + 1;
      }
      continue;
    }
    if (/^H[1-3]$/.test(node.tagName) && headings.length < 12)
      headings.push(directText(node));
    if (
      controls.length >= 32 ||
      !node.matches(
        "a[href],button,[role=button],[role=link],[role=tab],[role=menuitem]",
      )
    )
      continue;
    // Do not aggregate potentially hidden/editable descendants into labels.
    const label = clean(
      node.getAttribute("aria-label") ||
        node.getAttribute("title") ||
        directText(node),
    );
    if (!label) continue;
    const rawRole = node.getAttribute("role");
    const role = ["button", "link", "tab", "menuitem"].includes(rawRole)
      ? rawRole
      : node.tagName === "A"
        ? "link"
        : "button";
    controls.push({
      role,
      label,
      disabled:
        node.disabled === true || node.getAttribute("aria-disabled") === "true",
      ...(role === "link" && { href: safeUrl(node.getAttribute("href")) }),
    });
  }
  // Read visible top-level HTML video state only; never media URLs, network
  // requests, iframe contents or playback mutations. Values remain untrusted.
  const media = [];
  for (const node of document.querySelectorAll("video")) {
    if (media.length >= 4 || performance.now() - started > 60) break;
    if (!visible(node)) continue;
    const seconds = (v) =>
      Number.isFinite(v) && v >= 0 && v <= 2592000
        ? Math.round(v * 1000) / 1000
        : null;
    const seekable = [];
    try {
      for (let i = 0; i < Math.min(4, node.seekable.length); i++) {
        const start = seconds(node.seekable.start(i)),
          end = seconds(node.seekable.end(i));
        if (start !== null && end !== null && end >= start)
          seekable.push([start, end]);
      }
    } catch {
      /* A source may change during this read-only sample. */
    }
    media.push({
      currentTime: seconds(node.currentTime),
      duration: seconds(node.duration),
      paused: node.paused === true,
      ended: node.ended === true,
      seeking: node.seeking === true,
      muted: node.muted === true,
      volume: Number.isFinite(node.volume) ? node.volume : null,
      seekable,
    });
  }
  return JSON.stringify({
    version: 1,
    url: safeUrl(location.href),
    title: clean(document.title, 240),
    text: text.join(" ").slice(0, 3200),
    headings,
    controls,
    media,
    truncated,
  });
}
module.exports = { collectBrowserDom };
