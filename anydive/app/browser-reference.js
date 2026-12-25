const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { collectBrowserDom } = require("./browser-dom");
const { browserFor } = require("./browser-tabs");
const run = promisify(execFile);

function scriptFor(bundlePath) {
  const browser = browserFor("", bundlePath);
  // Start with Chrome only. Other AppleScript dialects are not assumed equal.
  if (browser?.key !== "chrome") return null;
  const id = /canary/i.test(bundlePath)
    ? "com.google.Chrome.canary"
    : "com.google.Chrome";
  const script = `(${collectBrowserDom.toString()})()`;
  return [
    `if application id ${JSON.stringify(id)} is not running then return ""`,
    `tell application id ${JSON.stringify(id)}`,
    '  if frontmost is false then return ""',
    '  if (count of windows) is 0 then return ""',
    '  if (mode of front window as text) is not "normal" then return ""',
    "  set winId to id of front window",
    "  set tabId to id of active tab of front window",
    "  set beforeUrl to URL of active tab of front window",
    `  set resultText to execute active tab of front window javascript ${JSON.stringify(script)}`,
    '  if frontmost is false then return ""',
    '  if (id of front window) is not winId then return ""',
    '  if (id of active tab of front window) is not tabId then return ""',
    '  if (URL of active tab of front window) is not beforeUrl then return ""',
    "  return resultText",
    "end tell",
  ].join("\n");
}
const text = (v, n) =>
  typeof v === "string"
    ? v
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .trim()
        .slice(0, n)
    : "";
function safeUrl(raw) {
  if (typeof raw !== "string" || raw.length > 4096) return "";
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return "";
    return (u.origin + u.pathname).slice(0, 500);
  } catch {
    return "";
  }
}
function parseReference(raw) {
  if (typeof raw !== "string" || raw.length > 24000) return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const url = safeUrl(value?.url);
  if (
    value?.version !== 1 ||
    !url ||
    !Array.isArray(value.controls) ||
    value.controls.length > 32 ||
    !Array.isArray(value.headings) ||
    value.headings.length > 12
  )
    return null;
  const controls = value.controls.flatMap((row) => {
    const label = text(row?.label, 160);
    if (!label || !["button", "link", "tab", "menuitem"].includes(row?.role))
      return [];
    return [
      {
        role: row.role,
        label,
        disabled: row.disabled === true,
        ...(row.role === "link" && { href: safeUrl(row.href) }),
      },
    ];
  });
  const seconds = (v) =>
    Number.isFinite(v) && v >= 0 && v <= 2592000
      ? Math.round(v * 1000) / 1000
      : null;
  const media =
    Array.isArray(value.media) && value.media.length <= 4
      ? value.media.flatMap((row) => {
          if (
            !row ||
            ![row.paused, row.ended, row.seeking, row.muted].every(
              (v) => typeof v === "boolean",
            )
          )
            return [];
          return [
            {
              currentTime: seconds(row.currentTime),
              duration: seconds(row.duration),
              paused: row.paused,
              ended: row.ended,
              seeking: row.seeking,
              muted: row.muted,
              volume:
                Number.isFinite(row.volume) &&
                row.volume >= 0 &&
                row.volume <= 1
                  ? row.volume
                  : null,
              seekable: Array.isArray(row.seekable)
                ? row.seekable
                    .slice(0, 4)
                    .filter(
                      (r) =>
                        Array.isArray(r) &&
                        r.length === 2 &&
                        seconds(r[0]) !== null &&
                        seconds(r[1]) !== null &&
                        r[1] >= r[0],
                    )
                    .map((r) => r.map(seconds))
                : [],
            },
          ];
        })
      : [];
  return {
    source: "browser-dom",
    url,
    title: text(value.title, 240),
    text: text(value.text, 3200),
    headings: value.headings.map((v) => text(v, 160)).filter(Boolean),
    controls,
    ...(media.length ? { media } : {}),
    truncated: value.truncated === true,
  };
}

class BrowserReference {
  constructor({
    enabled = () => false,
    target = () => "",
    context = () => "",
    exec = run,
    clock = () => performance.now(),
    timeoutMs = 350,
    report = () => {},
  } = {}) {
    Object.assign(this, {
      enabled,
      target,
      context,
      exec,
      clock,
      timeoutMs,
      report,
    });
    this.retryAt = 0;
  }
  reset() {
    if (this.pending) {
      this.pending.invalidated = true;
      this.pending.controller.abort();
    }
    this.retryAt = 0;
  }
  async read({ signal } = {}) {
    if (
      !this.enabled() ||
      signal?.aborted ||
      this.pending ||
      this.clock() < this.retryAt
    )
      return null;
    const bundle = this.target(),
      script = scriptFor(bundle);
    if (!script) return null;
    const context = this.context(),
      controller = new AbortController();
    const job = { controller };
    this.pending = job;
    let timer, onAbort;
    const aborted = new Promise((resolve) => {
      onAbort = () => {
        controller.abort();
        resolve(null);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      controller.signal.addEventListener("abort", () => resolve(null), {
        once: true,
      });
      timer = setTimeout(onAbort, this.timeoutMs);
    });
    try {
      const response = Promise.resolve()
        .then(() =>
          this.exec("/usr/bin/osascript", ["-e", script], {
            timeout: this.timeoutMs,
            maxBuffer: 32 * 1024,
            signal: controller.signal,
          }),
        )
        .catch(() => null);
      const result = await Promise.race([response, aborted]);
      if (
        job.invalidated ||
        signal?.aborted ||
        !this.enabled() ||
        bundle !== this.target() ||
        context !== this.context()
      )
        return null;
      const page = controller.signal.aborted
        ? null
        : parseReference(result?.stdout);
      if (!page) this.retryAt = this.clock() + 15000;
      try {
        this.report(page ? "ready" : "missing");
      } catch {}
      return page;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (this.pending === job) this.pending = null;
    }
  }
}
module.exports = { BrowserReference, scriptFor, parseReference };
