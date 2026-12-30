const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { collectBrowserDom } = require("./browser-dom");
const { browserFor } = require("./browser-tabs");
const run = promisify(execFile);

function scriptFor(bundlePath, collection) {
  const browser = browserFor("", bundlePath);
  // Explicit adapters only; do not assume Safari/other dialects are identical.
  if (!["chrome", "edge"].includes(browser?.key)) return null;
  const id =
    browser.key === "edge"
      ? browser.bundleIds[0]
      : /canary/i.test(bundlePath)
        ? "com.google.Chrome.canary"
        : "com.google.Chrome";
  if (
    collection &&
    (!["links", "page"].includes(collection.kind) ||
      !Number.isInteger(collection.limit) ||
      collection.limit < 1 ||
      collection.limit > 32)
  )
    return null;
  const script = collection
    ? `(${require("./browser-task-dom").collectTaskPage.toString()})(${JSON.stringify(collection.kind)},${collection.limit})`
    : `(${collectBrowserDom.toString()})()`;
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
    ...(collection
      ? [
          '  set revisionText to execute active tab of front window javascript "String(performance.timeOrigin)"',
        ]
      : []),
    '  if frontmost is false then return ""',
    '  if (id of front window) is not winId then return ""',
    '  if (id of active tab of front window) is not tabId then return ""',
    '  if (URL of active tab of front window) is not beforeUrl then return ""',
    '  return "anydive-tab-v1" & linefeed & (winId as text) & linefeed & (tabId as text) & linefeed & beforeUrl & linefeed & ' +
      (collection ? "revisionText & linefeed & " : "") +
      "resultText",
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
    actionTimeoutMs = 1200,
    report = () => {},
  } = {}) {
    Object.assign(this, {
      enabled,
      target,
      context,
      exec,
      clock,
      timeoutMs,
      actionTimeoutMs,
      report,
    });
    this.retryAt = 0;
  }
  reset() {
    this.binding = null;
    if (this.pending) {
      this.pending.invalidated = true;
      this.pending.controller.abort();
    }
    this.retryAt = 0;
    this.collection?.abort();
    this.collectionRetry = null;
  }
  collectionCapability() {
    const supported = ["chrome", "edge"].includes(
      browserFor("", this.target())?.key,
    );
    const cooling =
      this.collectionRetry?.bundle === this.target() &&
      this.collectionRetry.context === this.context() &&
      this.clock() < this.collectionRetry.until;
    return {
      available: this.enabled() && supported && !cooling,
      reason: !this.enabled()
        ? "disabled"
        : !supported
          ? "unsupported-browser"
          : cooling
            ? "temporarily-unavailable"
            : "ready",
    };
  }
  // Independent of resident read()/its pending sample: neither lane holds the
  // desktop input lease or replaces the other's action binding.
  async collect({ kind, limit, signal } = {}) {
    signal?.throwIfAborted();
    const capability = this.collectionCapability();
    if (!capability.available)
      return { status: "unavailable", reason: capability.reason };
    if (this.collection)
      return { status: "unavailable", reason: "collection-busy" };
    const bundle = this.target(),
      context = this.context();
    const script = scriptFor(bundle, { kind, limit });
    if (!script) return { status: "unavailable", reason: "invalid-collection" };
    const controller = new AbortController();
    this.collection = controller;
    const bounded = AbortSignal.any(
      [
        controller.signal,
        signal,
        AbortSignal.timeout(this.actionTimeoutMs),
      ].filter(Boolean),
    );
    const began = this.clock();
    try {
      const result = await require("./visual-lanes").abortable(
        Promise.resolve().then(() => {
          bounded.throwIfAborted();
          return this.exec("/usr/bin/osascript", ["-e", script], {
            signal: bounded,
            timeout: this.actionTimeoutMs,
            maxBuffer: 256 * 1024,
          });
        }),
        bounded,
      );
      bounded.throwIfAborted();
      if (
        !this.enabled() ||
        this.target() !== bundle ||
        this.context() !== context
      )
        return { status: "unavailable", reason: "stale-context" };
      const raw = result?.stdout;
      if (typeof raw !== "string" || !raw.startsWith("anydive-tab-v1\n"))
        throw Error("unavailable");
      const [, win, tab, url, revision, ...body] = raw.split("\n");
      const data = require("./browser-task-dom").parseCollection(
        body.join("\n"),
        kind,
        limit,
      );
      if (
        !/^\d{1,16}$/u.test(win) ||
        !/^\d{1,16}$/u.test(tab) ||
        !data ||
        data.url !== url ||
        !revision.trim() ||
        Number(revision) !== data.documentRevision
      )
        throw Error("invalid collection binding");
      const bindingId = require("node:crypto")
        .createHash("sha256")
        .update(
          JSON.stringify([
            bundle,
            context,
            win,
            tab,
            url,
            data.documentRevision,
          ]),
        )
        .digest("hex")
        .slice(0, 32);
      return {
        status: data.coverage.truncated ? "partial" : "collected",
        records: data.records,
        provenance: { bindingId, page: safeUrl(url), coverage: data.coverage },
        capturedAt: require("./system-clock").decisionTime(),
        durationMs: Math.round(this.clock() - began),
      };
    } catch {
      signal?.throwIfAborted();
      if (controller.signal.aborted) throw controller.signal.reason;
      this.collectionRetry = { bundle, context, until: this.clock() + 15000 };
      return {
        status: "unavailable",
        reason: "browser-collection-unavailable",
        durationMs: Math.round(this.clock() - began),
      };
    } finally {
      if (this.collection === controller) this.collection = null;
    }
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
      let raw = result?.stdout;
      let binding;
      if (typeof raw === "string" && raw.startsWith("anydive-tab-v1\n")) {
        const [, win, tab, url, ...body] = raw.split("\n");
        if (/^\d{1,16}$/u.test(win) && /^\d{1,16}$/u.test(tab) && safeUrl(url))
          binding = { win, tab, url, bundle, context, at: this.clock() };
        raw = body.join("\n");
      }
      const page = controller.signal.aborted ? null : parseReference(raw);
      this.binding = page && binding ? binding : null;
      if (page && binding)
        page.stateEvidence = {
          source: "browser-dom",
          capturedAt: this.clock(),
        };
      if (page && binding)
        page.interfaces = [
          "media_pause",
          "media_play",
          "media_seek",
          "media_volume",
        ];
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
  async act(step, { signal, check, dispatch }) {
    const binding = this.binding;
    const unsupported = (reason, failureKind = "unavailable") => ({
      status: "not-dispatched",
      route: "browser-dom",
      reason,
      failureKind,
    });
    if (
      !binding ||
      !this.enabled() ||
      binding.bundle !== this.target() ||
      binding.context !== this.context() ||
      this.clock() - binding.at > 5000
    )
      return unsupported(
        "No current browser binding; inspect the active tab or use a visible control.",
        this.enabled() ? "stale-context" : "unavailable",
      );
    const browser = browserFor("", binding.bundle);
    if (!["chrome", "edge"].includes(browser?.key))
      return unsupported("Browser interface unavailable.");
    if (!require("./pilot/structured-actions").mediaActions.has(step.action))
      return unsupported("Unsupported typed browser action.");
    const numeric = ["media_seek", "media_volume"].includes(step.action);
    const value = numeric ? Number(step.text) : null;
    if (
      numeric &&
      (!Number.isFinite(value) ||
        value < 0 ||
        value > (step.action === "media_volume" ? 1 : 2592000))
    )
      return unsupported("Invalid media value.");
    const id =
      browser.key === "chrome" && /canary/i.test(binding.bundle)
        ? "com.google.Chrome.canary"
        : browser.bundleIds[0];
    const js = `(${require("./browser-media").operateMedia.toString()})(${JSON.stringify(step.action)},${JSON.stringify(value)})`;
    const script = [
      `if application id ${JSON.stringify(id)} is not running then return ""`,
      `tell application id ${JSON.stringify(id)}`,
      'if frontmost is false then return ""',
      'if (count of windows) is 0 then return ""',
      'if (mode of front window as text) is not "normal" then return ""',
      `if (id of front window as text) is not ${JSON.stringify(binding.win)} then return ""`,
      `if (id of active tab of front window as text) is not ${JSON.stringify(binding.tab)} then return ""`,
      `if URL of active tab of front window is not ${JSON.stringify(binding.url)} then return ""`,
      `set resultText to execute active tab of front window javascript ${JSON.stringify(js)}`,
      'if frontmost is false then return "unknown"',
      `if (id of front window as text) is not ${JSON.stringify(binding.win)} then return "unknown"`,
      `if (id of active tab of front window as text) is not ${JSON.stringify(binding.tab)} then return "unknown"`,
      `if URL of active tab of front window is not ${JSON.stringify(binding.url)} then return "unknown"`,
      "return resultText",
      "end tell",
    ].join("\n");
    signal.throwIfAborted();
    check();
    await dispatch();
    this.binding = null; // no second operation from the same sample
    try {
      const bounded = AbortSignal.any([
        signal,
        AbortSignal.timeout(this.actionTimeoutMs),
      ]);
      const result = await require("./visual-lanes").abortable(
        this.exec("/usr/bin/osascript", ["-e", script], {
          signal: bounded,
          timeout: this.actionTimeoutMs,
          maxBuffer: 4096,
        }),
        bounded,
      );
      signal.throwIfAborted();
      check();
      if (
        !this.enabled() ||
        binding.bundle !== this.target() ||
        binding.context !== this.context()
      )
        return {
          status: "unknown",
          route: "browser-dom",
          reason: "Context changed after dispatch.",
        };
      if (String(result?.stdout || "").trim() === "")
        return unsupported(
          "Tab changed before dispatch; recapture.",
          "stale-context",
        );
      const row = JSON.parse(result.stdout);
      if (
        !["not-dispatched", "unknown", "dispatched", "verified"].includes(
          row?.status,
        )
      )
        throw Error("Invalid result");
      return {
        status: row.status,
        route: "browser-dom",
        reason: String(row.reason || "").slice(0, 240),
        state: row.state,
        ...(row.status === "verified" && {
          evidence: {
            source: "browser-dom",
            detail:
              "Bound browser adapter read back the requested player state.",
            observedAt: this.clock(),
          },
        }),
        ...(["unavailable", "ambiguous"].includes(row.failureKind) && {
          failureKind: row.failureKind,
        }),
      };
    } catch (error) {
      signal.throwIfAborted();
      return {
        status: "unknown",
        route: "browser-dom",
        reason:
          "Browser response unavailable; inspect actual playback before replay.",
      };
    }
  }
}
module.exports = { BrowserReference, scriptFor, parseReference };
