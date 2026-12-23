const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { gzipSync, gunzipSync } = require("node:zlib");
const { normalizeBuild } = require("./build-info");

const enums = {
  replyKind: ["answer", "result"],
  mode: ["action", "answer"],
  speechPhase: ["idle", "recording", "awaiting-final", "settling"],
  networkCode: [
    "ENOTFOUND",
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "CERT_HAS_EXPIRED",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_PRX_CONN",
    "EAI_AGAIN",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "EPIPE",
  ],
  file: [
    "main.js",
    "bar.js",
    "setup.js",
    "providers.js",
    "mac-speech.js",
    "native-dictation.js",
    "voice-playback.js",
    "narration-playback.js",
    "openless-speech.js",
    "key-check.js",
    "voice-settings.js",
    "i18n.js",
    "deepseek.js",
    "commands.js",
    "web-address.js",
    "input-guard.js",
    "input-idle.js",
    "mac-narration.js",
    "live-captions.js",
    "caption-track.js",
    "screen-watch.js",
    "text-match.js",
    "translate-caption.js",
    "system-speech.js",
    "system-audio.js",
    "bleed.js",
  ],
  provider: [
    "api",
    "deepseek",
    "custom",
    "vercel",
    "gemini",
    "openrouter",
    "routerlive",
    "chatgpt",
    "ollama",
    "studio",
    "minicpm",
  ],
  source: ["macos", "openless", "sherpa", "input-method", "provider"],
  model: [
    "deepseek-chat",
    "deepseek-reasoner",
    "deepseek-flash",
    "deepseek-pro",
  ],
  method: [
    "system",
    "wechat",
    "sogou",
    "iflytek",
    "baidu",
    "windows",
    "typeless",
  ],
  state: [
    "skipped",
    "valid",
    "invalid",
    "forbidden",
    "quota",
    "limited",
    "redirect",
    "unsupported",
    "unavailable",
    "unverified",
    "missing",
    "timeout",
    "network",
    "saved",
    "waiting",
    "answered",
    "removed",
    "cancelled",
    "failed",
    "ready",
    "manual",
    "automatic",
    "playing",
    "ended",
    "started",
    "planned",
    "preview",
    "completed",
  ],
  stage: [
    "main",
    "startup",
    "preferences",
    "discovery",
    "permissions",
    "key-save",
    "key-check",
    "voice",
    "microphone",
    "vad",
    "recognizer",
    "narrator",
    "renderer",
    "model",
    "general",
    "export",
    "shortcut",
    "action",
    "captions",
    "system-audio",
  ],
  errorKind: [
    "Error",
    "TypeError",
    "RangeError",
    "SyntaxError",
    "AbortError",
    "TimeoutError",
    "NotAllowedError",
    "NotFoundError",
    "NotReadableError",
    "SecurityError",
    "OperationError",
  ],
  reason: [
    "action-result",
    "muted",
    "speech-in-progress",
    "stale-turn",
    "task-error",
    "user-input",
    "preview",
    "silence",
    "segment-limit",
    "microphone-ended",
    "display-ended",
    "stop-button",
    "command-submit",
    "renderer-error",
    "shortcut",
    "settings",
    "hide",
    "escape",
    "tray",
    "clean-exit",
    "abnormal-exit",
    "killed",
    "crashed",
    "oom",
    "launch-failed",
    "integrity-failure",
    "http",
    "network",
    "timeout",
    "cancelled",
    "invalid-plan",
    "browser-open",
    "auth-start",
    "auth-code-timeout",
    "auth-incomplete",
    "auth-expired",
    "auth-denied",
    "auth-required",
    "secure-storage",
    "helper-start",
    "helper-missing",
    "proxy-unsupported",
    "response",
    "storage-error",
    "access-denied",
    "private-required",
  ],
  input: [
    "ready",
    "allow",
    "blocked",
    "restart",
    "unsupported",
    "unknown",
    "settings",
    "restricted",
    "test",
    "help",
  ],
  screen: [
    "ready",
    "allow",
    "blocked",
    "restart",
    "unsupported",
    "unknown",
    "settings",
    "restricted",
    "test",
    "help",
  ],
  mic: [
    "ready",
    "allow",
    "blocked",
    "restart",
    "unsupported",
    "unknown",
    "settings",
    "restricted",
    "test",
    "help",
  ],
  action: [
    "input",
    "screen",
    "desktop",
    "mic",
    "help",
    "poll",
    "open",
    "open_url",
    "create_text",
    "move",
    "click",
    "double",
    "double_click",
    "right",
    "right_click",
    "down",
    "up",
    "drag",
    "scroll",
    "press",
    "hotkey",
    "keydown",
    "keyup",
    "release",
    "type",
    "paste",
    "sleep",
    "wait",
    "inspect",
    "observe",
    "display",
    "label",
    "box",
    "circle",
    "highlight",
    "line",
    "arrow",
    "clear",
    "delete",
    "done",
    "copy_region",
    "record",
  ],
  locale: [
    "zh-CN",
    "zh-TW",
    "zh-HK",
    "en-US",
    "en-GB",
    "ja-JP",
    "ko-KR",
    "fr-FR",
    "de-DE",
    "es-ES",
    "auto",
  ],
};
const events = new Set([
  "start",
  "quit",
  "error",
  "permissions",
  "settings",
  "key-check",
  "voice-start",
  "voice-ready",
  "voice-audio",
  "voice-activity",
  "voice-stop",
  "voice-caption",
  "voice-final",
  "voice-listening",
  "voice-segment",
  "voice-context",
  "voice-playback",
  "voice-bleed",
  "voice-echo",
  "caption",
  "system-audio",
  "question",
  "ime",
  "apple-error",
  "renderer-exit",
  "export",
  "task",
  "action",
  "diagnostic-auth",
]);
const domains = [
  "kAFAssistantErrorDomain",
  "kLSRErrorDomain",
  "NSURLErrorDomain",
  "SFSpeechErrorDomain",
  "NSCocoaErrorDomain",
  "AVFoundationErrorDomain",
];

// No arbitrary strings: vendor error messages, paths, URLs, window titles,
// transcripts, configuration and request bodies never enter the log.
function fields(value = {}) {
  const out = {};
  if (/^internal-(?:macos|voice)-[0-9]{8}(?:\.[0-9]+)?$/.test(value.tag))
    out.tag = value.tag;
  if (/^[a-f0-9]{40}$/.test(value.revision)) out.revision = value.revision;
  if (/^\d+(?:\.\d+){1,3}$/.test(value.version)) out.version = value.version;
  for (const [key, values] of Object.entries(enums))
    if (values.includes(value[key])) out[key] = value[key];
  for (const key of [
    "testOnly",
    "online",
    "onDevice",
    "supported",
    "configured",
    "echoControlled",
    "interrupted",
    "preview",
    "visual",
    "hasCaption",
  ])
    if (typeof value[key] === "boolean") out[key] = value[key];
  for (const key of [
    "httpStatus",
    "durationMs",
    "exitCode",
    "count",
    "line",
    "column",
    "segment",
    "audioFrames",
    "vadFrames",
    "quietMs",
    "completedCount",
    "speedPercent",
    "translateMs",
    "firstTokenMs",
    "scanCount",
    "sameCount",
    "noneCount",
    "captionCount",
    "partialCount",
    "gatedSkips",
    "translateFailed",
    "captionChars",
  ])
    if (Number.isSafeInteger(value[key]) && Math.abs(value[key]) <= 1e9)
      out[key] = value[key];
  if (Array.isArray(value.details))
    out.details = value.details
      .slice(0, 4)
      .filter(
        (d) => domains.includes(d?.domain) && Number.isSafeInteger(d.code),
      )
      .map(({ domain, code }) => ({ domain, code }));
  return out;
}

function errorFields(error) {
  const stack =
    typeof error?.stack === "string" ? error.stack.slice(0, 8192) : "";
  // Keep a code location without exporting stack messages, function arguments,
  // usernames, directories, URLs or vendor-controlled free text.
  const location = stack.match(/[/\\]app[/\\]([a-z-]+\.js):(\d+):(\d+)/);
  const message =
    typeof error === "string" ? error : String(error?.message || "");
  const httpStatus = Number(/\bHTTP\s+([45]\d\d)\b/i.exec(message)?.[1]);
  const networkCode =
    error?.code ||
    error?.cause?.code ||
    /\b(UND_ERR_[A-Z_]+|E(?:CONNREFUSED|CONNRESET|NOTFOUND|TIMEDOUT|HOSTUNREACH|NETUNREACH|PIPE)|EAI_AGAIN)\b/.exec(
      message,
    )?.[1];
  const reason = httpStatus
    ? "http"
    : error?.name === "TimeoutError"
      ? "timeout"
      : error?.name === "AbortError" ||
          /^(?:Action cancelled|Cancelled)$/.test(message)
        ? "cancelled"
        : enums.networkCode.includes(networkCode) ||
            /^(?:fetch failed|network error)$/i.test(message)
          ? "network"
          : message === "Could not ask the default browser to open this page."
            ? "browser-open"
            : /^(?:Invalid |Unsupported action|Expected |Use a complete HTTP|Use a website address|Use only the exact fields|The open steps)/.test(
                  message,
                )
              ? "invalid-plan"
              : undefined;
  return fields({
    ...(httpStatus ? { httpStatus } : {}),
    networkCode,
    reason,
    errorKind: error?.name,
    ...(location
      ? {
          file: location[1],
          line: Number(location[2]),
          column: Number(location[3]),
        }
      : {}),
  });
}

function cleanRecords(records) {
  return (Array.isArray(records) ? records : []).slice(-10000).flatMap((r) => {
    if (
      !r ||
      !events.has(r.event) ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.time) ||
      !/^[a-f0-9-]{36}$/.test(r.session)
    )
      return [];
    return [{ time: r.time, session: r.session, event: r.event, ...fields(r) }];
  });
}

// Persisted outbox files are untrusted too. Rebuild a report from the same
// allowlist on every upload; never upload an arbitrary file from userData.
function sanitizeBundle(buffer) {
  const report = JSON.parse(
    gunzipSync(buffer, { maxOutputLength: 4 * 1024 * 1024 }),
  );
  if (report.schema !== 1 || report.build?.channel !== "internal")
    throw Error("Invalid diagnostic report.");
  return gzipSync(
    JSON.stringify({
      schema: 1,
      build: normalizeBuild(report.build),
      version: /^\d+(?:\.\d+){1,3}$/.test(report.version) ? report.version : "",
      platform: ["darwin", "win32", "linux"].includes(report.platform)
        ? report.platform
        : "unknown",
      arch: ["arm64", "x64", "ia32"].includes(report.arch)
        ? report.arch
        : "unknown",
      osVersion: /^\d+(?:\.\d+){0,3}$/.test(report.osVersion)
        ? report.osVersion
        : "",
      records: cleanRecords(report.records),
    }),
  );
}

function createDiagnostics({
  directory,
  build,
  version,
  platform = process.platform,
  arch = process.arch,
  osVersion = "",
  maxBytes = 256 * 1024,
}) {
  const enabled = build.channel === "internal";
  const session = randomUUID();
  const file = path.join(directory, "diagnostics.jsonl");
  const files = [file + ".2", file + ".1", file];
  let available = false;
  const metadata = {
    schema: 1,
    build: normalizeBuild(build),
    version: /^\d+(?:\.\d+){1,3}$/.test(version) ? version : "",
    platform: ["darwin", "win32", "linux"].includes(platform)
      ? platform
      : "unknown",
    arch: ["arm64", "x64", "ia32"].includes(arch) ? arch : "unknown",
    osVersion: /^\d+(?:\.\d+){0,3}$/.test(osVersion) ? osVersion : "",
  };
  if (enabled) {
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.chmodSync(directory, 0o700);
      available = true;
    } catch {}
  }
  function record(event, value) {
    if (!available || !events.has(event)) return;
    try {
      const line =
        JSON.stringify({
          time: new Date().toISOString(),
          session,
          event,
          ...fields(value),
        }) + "\n";
      if (
        fs.existsSync(file) &&
        fs.statSync(file).size + Buffer.byteLength(line) > maxBytes
      ) {
        fs.rmSync(files[0], { force: true });
        if (fs.existsSync(files[1])) fs.renameSync(files[1], files[0]);
        fs.renameSync(file, files[1]);
      }
      fs.appendFileSync(file, line, { mode: 0o600 });
      fs.chmodSync(file, 0o600);
    } catch {
      available = false;
    }
  }
  function bundle() {
    if (!enabled || !available)
      throw Error("Local diagnostics are unavailable.");
    // Re-allowlist at export, including older files. Never include userData or
    // arbitrary adjacent files. Each file is bounded even if edited externally.
    const records = [];
    for (const name of files) {
      if (!fs.existsSync(name)) continue;
      const stat = fs.lstatSync(name);
      if (!stat.isFile() || stat.size > maxBytes) continue;
      for (const line of fs.readFileSync(name, "utf8").split("\n")) {
        try {
          const r = JSON.parse(line);
          if (
            !events.has(r.event) ||
            !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.time) ||
            !/^[a-f0-9-]{36}$/.test(r.session)
          )
            continue;
          records.push({
            time: r.time,
            session: r.session,
            event: r.event,
            ...fields(r),
          });
        } catch {}
      }
    }
    return gzipSync(
      JSON.stringify(
        { ...metadata, exportedAt: new Date().toISOString(), records },
        null,
        2,
      ),
    );
  }
  return {
    enabled,
    directory,
    record,
    bundle,
    info: () => ({ enabled, available, build }),
  };
}

module.exports = { createDiagnostics, fields, errorFields, sanitizeBundle };
