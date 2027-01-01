const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { gzipSync, gunzipSync } = require("node:zlib");
const { normalizeBuild } = require("./build-info");
const { safeCode, safeRequestId } = require("./model-error");
// The complete snapshot includes several bounded event/payload rotations and
// thumbnails. Use the SAME budget for reading and uploading, not the 512 KiB
// rotation budget of one individual JSONL file. Allow for gzip framing too.
const maxBundleJsonBytes = 5 * 1024 * 1024;
const maxBundleBytes = maxBundleJsonBytes + 64 * 1024;
// Historical diagnostic schemas remain readable after removing external engines.
const speechErrorCodes = [
  "LOCAL_SPEECH_DEPENDENCY",
  "LOCAL_SPEECH_CONFIG",
  "LOCAL_SPEECH_INFERENCE",
  "LOCAL_SPEECH_MODEL",
  "LOCAL_SPEECH_VOICE",
  "LOCAL_SPEECH_START",
  "LOCAL_SPEECH_PYTHON_MISSING",
  "LOCAL_SPEECH_PYTHON_PERMISSION",
  "LOCAL_SPEECH_PYTHON_FORMAT",
  "LOCAL_SPEECH_TIMEOUT",
  "LOCAL_SPEECH_PROTOCOL",
  "LOCAL_SPEECH_EXIT",
  "LOCAL_SPEECH_FAILED",
];
const spawnCodes = [
  "ENOENT",
  "ENOTDIR",
  "EACCES",
  "EPERM",
  "ENOEXEC",
  "EMFILE",
  "ENFILE",
  "ENOMEM",
  "EAGAIN",
];

const enums = {
  requestStage: ["queue", "headers", "body"],
  abortSource: ["request-deadline", "caller", "scheduler"],
  finishReason: [
    "stop",
    "length",
    "tool_calls",
    "function_call",
    "content_filter",
  ],
  protocolStage: [
    "event-format",
    "output-limit",
    "finish-event",
    "tool-delta",
    "message-delta",
    "incomplete-stream",
  ],
  questionKind: ["clarification", "deletion", "effect-result", "guidance"],
  attentionMode: ["detail", "overview"],
  loopLane: ["execution", "supervision"],
  recoveryStrategy: [
    "pointer",
    "keyboard-find",
    "keyboard-navigation",
    "structured-ui",
    "direct-navigation",
    "focus",
    "inspect",
  ],
  loopState: [
    "method-excluded",
    "method-exhausted",
    "retry-available",
    "corrected-retry",
    "alternate-method",
    "waiting-evidence",
    "reassessing",
    "joining-review",
    "review-fallback",
    "route-progress",
    "route-target-mismatch",
    "proposal-rejected",
    "route-correction",
    "coordinate-repair",
    "waiting-change",
    "observation-wake",
    "new-evidence",
    "enter",
    "planning",
    "exhausted",
    "handoff",
    "recovered",
    "advised",
    "fallback-decision",
    "admitted",
    "scene-updated",
    "preparation-verified",
    "verified-preparation-progress",
    "recovery-exhausted",
    "prerequisite-resolved",
    "protocol-normalized",
    "protocol-accepted",
    "started",
    "completed",
    "discarded",
    "deferred",
    "cancelled",
    "unavailable",
  ],
  sceneMode: ["scene", "rps"],
  audioFailure: [
    "end-sequence",
    "block-sequence",
    "block-samples",
    "block-capacity",
    "buffer-create",
    "source-output",
  ],
  audioRouteEvent: [
    "started",
    "devices-changed",
    "track-muted",
    "track-unmuted",
    "track-ended",
    "context-state",
    "devices-unavailable",
  ],
  inputReadyState: ["live", "ended"],
  audioContextState: ["running", "suspended", "interrupted", "closed"],
  stepPhase: [
    "prepared",
    "dispatched",
    "reviewing",
    "planning",
    "verified",
    "not-achieved",
    "uncertain",
    "released",
    "discarded",
    "blocked",
    "retired",
    "waiting",
  ],
  taskPhase: [
    "loop",
    "intent",
    "evidence",
    "completed",
    "blocked",
    "contract",
    "reconcile",
    "output",
    "review",
    "evidence-wait",
  ],
  evidenceWaitState: ["waiting", "released"],
  outputState: ["queued", "delivered", "interrupted"],
  outputChannel: ["text", "speech"],
  taskKind: [
    "general",
    "open",
    "open-url",
    "close",
    "reload",
    "media",
    "scroll",
    "reading",
    "translation",
  ],
  scrollDirection: ["up", "down"],
  scrollAmount: ["one", "all"],
  scrollInput: ["wheel", "keyboard"],
  recordingProfile: ["balanced", "detail"],
  recordingCodec: ["h264", "vp8", "vp9", "unknown"],
  evidenceSource: [
    "endpoint",
    "post-dispatch",
    "current-state",
    "native-foreground",
  ],
  scrollResult: ["pending", "moved", "unchanged", "unknown", "context-changed"],
  storageBackend: ["local-vault", "legacy-electron"],
  signatureKind: ["development", "signed", "adhoc", "unsigned", "unknown"],
  presenceComponent: ["tray-image", "dock-image", "tray", "dock"],
  interactionSource: ["voice", "text", "camera", "screen", "system"],
  httpMethod: ["POST"],
  apiPath: ["chat-completions", "responses", "other"],
  inputSource: ["pilot", "focus", "legacy", "game", "preselect", "recovery"],
  workKind: ["planner", "observer", "memory", "speech"],
  scopeKind: ["desktop", "call", "text", "observation"],
  authority: ["observe", "control"],
  laneSource: ["screen", "camera", "call", "control"],
  effectState: [
    "prepared",
    "dispatched",
    "verified",
    "failed",
    "unknown",
    "compensated",
  ],
  effectAction: [
    "click",
    "double",
    "right",
    "drag",
    "down",
    "up",
    "keydown",
    "keyup",
    "press",
    "hotkey",
    "type",
    "paste",
    "scroll",
    "focus",
    "open",
    "switch",
    "open_url",
  ],
  quitSource: ["toolbar", "tray", "system", "window-closed"],
  recordingState: [
    "preparing",
    "recording",
    "saving",
    "saved",
    "failed",
    "limit",
    "timeout",
  ],
  localSpeechCode: speechErrorCodes,
  localSpeechMode: ["asr", "tts"],
  localSpeechEngine: [
    "sherpa",
    "sensevoice",
    "kokoro",
    "melo",
    "funasr",
    "qwen3-asr",
    "cosyvoice",
  ],
  spawnCode: spawnCodes,
  processSignal: [
    "SIGTERM",
    "SIGKILL",
    "SIGABRT",
    "SIGSEGV",
    "SIGILL",
    "SIGBUS",
  ],
  replyKind: ["answer", "result", "status"],
  mode: ["action", "answer"],
  endpointFamily: [
    "jdcloud-internal",
    "jdcloud-public",
    "qwen-beijing",
    "qwen-overseas",
    "deepseek",
    "openai",
    "other",
  ],
  requestProfile: [
    "task",
    "fast",
    "prefill",
    "summary",
    "deliberate",
    "capability",
  ],
  modelStreamPhase: ["bytes", "text", "tool"],
  reasoningMode: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  responseFormat: ["json_object", "json_schema", "text"],
  audioPhase: [
    "narration",
    "voice-selection",
    "synthesis",
    "playback",
    "text-progress",
  ],
  speechBackend: ["system-resident", "system-cli", "local", "cosyvoice"],
  audioReason: [
    "audio-connection",
    "audio-buffer",
    "audio-output",
    "invalid-audio",
    "playback-timeout",
  ],
  speechPhase: ["idle", "recording", "awaiting-final", "settling"],
  backlogSource: ["input", "vad", "recognizer"],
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
    "local-speech.js",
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
  source: [
    "macos",
    "openless",
    "sherpa",
    "funasr",
    "qwen3-asr",
    "cosyvoice",
    "system-audio",
    "input-method",
    "provider",
  ],
  role: ["owner", "guest", "unknown"],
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
    "observing",
    "prepared",
    "dispatched",
    "unknown",
    "compensated",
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
    "played",
    "closed",
    "ended",
    "started",
    "planned",
    "preview",
    "completed",
    "running",
    "executed",
    "replan",
    "fallback",
    "rejected",
    "interrupted",
    "retry",
    "answer",
    "streaming",
    "paused",
    "request",
    "audio",
    "shown",
    "hidden",
    "collapsed",
    "expanded",
    "parked",
    "restored",
    "camera-denied",
    "camera-on",
    "camera-off",
    "others-on",
    "others-off",
    "assist-on",
    "assist-off",
    "gesture-on",
    "gesture-off",
    "speaker-renamed",
    "detected",
    "headers",
    "ducked",
    "complete",
    "continue",
    "partial",
    "blocked",
    "waiting-evidence",
  ],
  intent: ["task", "redirect"],
  speculate: ["partial", "final"],
  prefill: ["warm", "miss", "off"],
  groundSource: ["consensus", "single", "refined", "zoom", "planner"],
  cropState: ["point", "none", "error", "invalid", "cancelled"],
  stage: [
    "main",
    "startup",
    "preferences",
    "discovery",
    "permissions",
    "key-save",
    "key-check",
    "voice-check",
    "voice",
    "microphone",
    "vad",
    "recognizer",
    "narrator",
    "narration",
    "playback",
    "renderer",
    "model",
    "general",
    "export",
    "shortcut",
    "action",
    "captions",
    "system-audio",
    "web",
    "call",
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
    "native-helper-start",
    "native-helper-error",
    "native-helper-exit",
    "native-helper-send",
    "native-helper-cancelled",
    "bounded-correction",
    "bounded-alternative-decision",
    "repaired-matching-prerequisite",
    "distinct-advisory-route",
    "verified-route-preparation",
    "verified-preparation",
    "post-diagnosis-decision",
    "recovery-no-progress",
    "alternate-interface",
    "answered-question",
    "question-capacity",
    "input-method",
    "native-foreground",
    "grounding-unverified",
    "protocol-format",
    "grounding-budget",
    "step-evidence",
    "method-failed",
    "pending-question",
    "goal-blocked",
    "recovery-exhausted",
    "recovery-current-state",
    "recovery-wait-expired",
    "capture-context-unstable",
    "capture-timeout",
    "recovery-fallback-ready",
    "step-plan-context-changed",
    "recovery-no-new-route",
    "recovery-review-unavailable",
    "owner-resume",
    "dependent-input-unverified",
    "whole-task-review",
    "task-review-unavailable",
    "step-review-unavailable",
    "snapshot",
    "input",
    "automatic",
    "resident-context",
    "explicit-goal",
    "scene-rate-budget",
    "task-stopped",
    "source-closed",
    "replaced",
    "schedule-owner",
    "schedule-goal",
    "schedule-user-input",
    "schedule-permission",
    "schedule-input-busy",
    "schedule-question",
    "schedule-blocked",
    "schedule-effect",
    "schedule-budget",
    "schedule-review",
    "schedule-superseded",
    "schedule-source",
    "media-context-read",
    "scene-output-busy",
    "scene-frame-pair",
    "scene-not-ready",
    "scene-pose-unsettled",
    "scene-timeout",
    "scene-work-cancelled",
    "scene-published",
    "scene-expired",
    "scene-newer-frame",
    "step-verified",
    "step-not-achieved",
    "step-uncertain",
    "step-context-changed",
    "step-page-changed",
    "step-stale-frame",
    "step-missing-boundary",
    "step-review-failed",
    "step-review-timeout",
    "step-user-confirmed",
    "navigation-unconfirmed",
    "navigation-review-failed",
    "viewport-reached",
    "viewport-not-reached",
    "viewport-uncertain",
    "viewport-unavailable",
    "viewport-context-changed",
    "viewport-not-applicable",
    "render-timeout",
    "renderer-not-visible",
    "reference-unavailable",
    "low-texture",
    "tracking-lost",
    "frame-unavailable",
    "frame-size",
    "invalid-box",
    "expired",
    "source-changed",
    "task-token-budget",
    "near-end-probe",
    "near-end-unconfirmed",
    "playback-not-audible",
    "volume-already-low",
    "owner-duck",
    "volume-restored",
    "volume-changed",
    "volume-restore-failed",
    "volume-unavailable",
    "target-preflight",
    "fresh-target-correction",
    "independent-scroll-review",
    "brief-result",
    "internal-status",
    "stale-reply",
    "reply-conflict",
    "target-not-found",
    "invalid-location-response",
    "ambiguous-target",
    "low-confidence",
    "opened",
    "still-list",
    "uncertain",
    "owner-only",
    "voiceprint",
    "identity-pending",
    "owner",
    "pass",
    "pass-through",
    "owner-over-media",
    "echo",
    "bleed",
    "enrollment",
    "no-transcript",
    "confirmed",
    "controller-overlap",
    "command-complete",
    "proposal-expired",
    "lost-hand",
    "multiple-hands",
    "hand-jump",
    "stale-frame",
    "target-changed",
    "physical-input",
    "gesture-stale",
    "gesture-failed",
    "tracking-unavailable",
    "tracking-timeout",
    "tracking-failed",
    "input-failed",
    "release-failed",
    "mode-change",
    "display-changed",
    "new-command",
    "closed",
    "overlay-failed",
    "renderer-failed",
    "camera-ended",
    "select-target",
    "paused",
    "action-result",
    "muted",
    "voice-off",
    "no-dictation",
    "voice-missing",
    "stream-error",
    "invalid-response",
    "output-limit",
    "incomplete-stream",
    "synthesis-failed",
    "playback-failed",
    "voice-discovery-failed",
    "speech-in-progress",
    "audio-backlog",
    "vad-timeout",
    "recognition-failed",
    "recognition-timeout",
    "stale-turn",
    "question-changed",
    "task-error",
    "user-input",
    "preview",
    "silence",
    "segment-limit",
    "microphone-ended",
    "display-ended",
    "stop-button",
    "reply-button",
    "voice-command",
    "model-control",
    "caption-control",
    "call-mode",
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
    "matched",
    "mismatch",
    "unenrolled",
    "short",
    "quiet",
    "unavailable",
    "budget",
    "failed",
    "idle",
    "no-frames",
    "read-failed",
    "capture-failed",
    "permission",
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
    "draw",
    "ask",
    "art",
    "paths",
    "batch",
    "undo",
    "stop",
  ],
  shape: [
    "tree",
    "heart",
    "text",
    "letters",
    "sun",
    "moon",
    "cloud",
    "star",
    "flower",
    "house",
    "cat",
    "fish",
    "butterfly",
    "smile",
    "line",
    "circle",
    "arrow",
    "box",
  ],
  surface: ["auto", "screen", "call"],
  gesture: [
    "none",
    "one",
    "two",
    "three",
    "four",
    "five",
    "ok",
    "thumbUp",
    "thumbDown",
    "pointLeft",
    "pointRight",
    "fist",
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
  "native-access",
  "step-feedback",
  "viewport-feedback",
  "perception",
  "desktop-attention",
  "sensor-input",
  "voice-partial",
  "app-presence",
  "local-storage",
  "interaction",
  "scene-watch",
  "location-hint",
  "ink",
  "game-mode",
  "start",
  "quit",
  "quit-request",
  "case-recording",
  "error",
  "permissions",
  "settings",
  "key-check",
  "voice-start",
  "voice-route",
  "voice-startup",
  "voice-check",
  "voice-ready",
  "local-speech",
  "local-asr",
  "voice-audio",
  "voice-activity",
  "voice-stop",
  "voice-caption",
  "voice-final",
  "voice-transcript",
  "voice-admission",
  "voice-listening",
  "voice-segment",
  "voice-context",
  "voice-playback",
  "effect-recovery",
  "voice-bleed",
  "voice-echo",
  "voiceprint",
  "voiceprint-enrollment",
  "duck",
  "caption",
  "system-audio",
  "web",
  "question",
  "ime",
  "apple-error",
  "renderer-exit",
  "export",
  "task",
  "task-handoff",
  "task-route",
  "task-feedback",
  "model-request",
  "model-payload",
  "narration",
  "speech-preference",
  "turn-interrupt",
  "action",
  "navigation-feedback",
  "planner",
  "switch",
  "goal",
  "work",
  "input-lease",
  "effect",
  "call",
  "gesture",
  "art",
  "diagnostic-auth",
  "ui",
]);
const domains = [
  "kAFAssistantErrorDomain",
  "kLSRErrorDomain",
  "NSURLErrorDomain",
  "SFSpeechErrorDomain",
  "NSCocoaErrorDomain",
  "AVFoundationErrorDomain",
];

function boundedText(value, limit) {
  if (typeof value !== "string") return undefined;
  const text = value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ")
    .trim();
  return text ? text.slice(0, limit) : undefined;
}

function numericFields(value, keys) {
  if (!value || typeof value !== "object") return undefined;
  const out = {};
  for (const key of keys)
    if (Number.isSafeInteger(value[key]) && Math.abs(value[key]) <= 1e9)
      out[key] = value[key];
  return Object.keys(out).length ? out : undefined;
}

const timingKeys = [
  "queue",
  "capture",
  "encode",
  "headers",
  "firstToken",
  "firstByte",
  "firstAction",
  "network",
  "cached",
  "grounding",
  "execution",
  "total",
  "tokens",
  "onset",
  "endpoint",
  "final",
  "merge",
  "firstCaption",
  "speech",
  "bleed",
  "lag",
  "mic",
  "system",
];
const groundingKeys = [
  "x",
  "y",
  "confidence",
  "votes",
  "targetVotes",
  "cropCount",
  "found",
  "none",
  "answered",
  "settled",
  "failed",
  "invalid",
];
const viewKeys = [
  "display",
  "frameTime",
  "imageWidth",
  "imageHeight",
  "images",
];

// Vendor error messages, paths, URLs, window titles, configuration and
// raw request bodies never enter the metadata log. Explicit internal payload
// traces use a separate bounded, redacted file. Planner rounds keep sanitized
// command text and the speech transcript that produced an action request so
// internal builds can replay a bad turn; both are redacted before they get here.
function fields(value = {}, event = "") {
  const out = {};
  if (event === "task-feedback" && /^[a-f0-9]{24}$/u.test(value.obligationKey))
    out.obligationKey = value.obligationKey;
  const asr = require("./local-asr-diagnostics").cleanASR(value.asr);
  if (asr) out.asr = asr;
  if (event === "case-recording") {
    out.captureObserved = value.captureObserved === true;
    for (const key of [
      "width",
      "height",
      "frameRate",
      "videoBitsPerSecond",
      "captureFrames",
      "captureFps",
      "captureGapMs",
      "chunkGapMs",
      "writeMs",
      "pendingBytes",
      "rendererLagMs",
    ])
      if (
        Number.isSafeInteger(value[key]) &&
        value[key] >= 0 &&
        value[key] <= 100_000_000
      )
        out[key] = value[key];
  }
  if (event === "location-hint") {
    if (Number.isSafeInteger(value.markerId) && value.markerId >= 0)
      out.markerId = value.markerId;
    if (require("./visual-hint").validBox(value.markerBox))
      out.markerBox = [...value.markerBox];
    const b = value.displayBounds;
    if (
      b &&
      ["x", "y", "width", "height"].every(
        (k) => Number.isFinite(b[k]) && Math.abs(b[k]) <= 1000000,
      ) &&
      b.width > 0 &&
      b.height > 0
    )
      out.displayBounds = Object.fromEntries(
        ["x", "y", "width", "height"].map((k) => [k, Math.round(b[k])]),
      );
    if (
      Number.isFinite(value.frameTime) &&
      value.frameTime >= 0 &&
      value.frameTime <= 1e14
    )
      out.frameTime = Math.round(value.frameTime);
  }
  if (
    event === "sensor-input" ||
    event === "perception" ||
    event === "desktop-attention"
  ) {
    for (const key of ["wallTime", "capturedAt", "analyzedAt"])
      if (Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= 1e14)
        out[key] = Math.round(value[key]);
    for (const key of ["contextKey", "frameHash"])
      if (/^[a-f0-9]{24}$/.test(value[key])) out[key] = value[key];
    if (Number.isSafeInteger(value.inputId) && value.inputId > 0)
      out.inputId = value.inputId;
    if (Number.isSafeInteger(value.eventId) && value.eventId > 0)
      out.eventId = value.eventId;
    if (["microphone", "text", "system"].includes(value.channel))
      out.channel = value.channel;
    if (["partial", "final"].includes(value.phase)) out.phase = value.phase;
    if (Array.isArray(value.inputIds))
      out.inputIds = value.inputIds
        .filter((id) => Number.isSafeInteger(id) && id > 0)
        .slice(0, 4);
    if (event === "perception") {
      for (const key of ["contextMatched", "circuitOpen"])
        if (typeof value[key] === "boolean") out[key] = value[key];
      for (const key of ["frameAgeMs", "retryAfterMs", "failures"])
        if (Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= 1e9)
          out[key] = Math.round(value[key]);
      for (const key of ["summary", "uncertainty"])
        if (typeof value[key] === "string")
          out[key] = boundedText(value[key], key === "summary" ? 500 : 300);
      for (const key of ["facts", "sceneFacts"])
        if (Array.isArray(value[key]))
          out[key] = value[key]
            .slice(0, 4)
            .map((v) => boundedText(v, 200))
            .filter(Boolean);
    }
  }
  if (
    Number.isSafeInteger(value.monotonicMs) &&
    value.monotonicMs >= 0 &&
    value.monotonicMs <= 1e12
  )
    out.monotonicMs = value.monotonicMs;
  if (
    Number.isSafeInteger(value.wallTimeMs) &&
    value.wallTimeMs >= 0 &&
    value.wallTimeMs <= 8640000000000000
  )
    out.wallTimeMs = value.wallTimeMs;
  if (/^[a-f0-9-]{36}$/.test(value.clockSession || ""))
    out.clockSession = value.clockSession;
  if (event === "model-payload") {
    for (const [key, kind] of [
      ["requestBody", "request"],
      ["responseBody", "response"],
    ]) {
      const clean = require("./model-payload").cleanPayload(value[key], kind);
      if (clean) out[key] = clean;
    }
  }
  if (event === "input-lease") {
    if (Number.isSafeInteger(value.leaseId) && value.leaseId > 0)
      out.leaseId = value.leaseId;
    if (
      ["queued", "acquired", "cancelled", "released", "blocked"].includes(
        value.operation,
      )
    )
      out.operation = value.operation;
  }
  if (event === "work" || event === "effect") {
    for (const key of ["workId", "goalId", "goalRevision", "effectId", "frame"])
      if (Number.isSafeInteger(value[key]) && value[key] >= 0)
        out[key] = value[key];
    if (
      ["started", "closed", "cancelled", "source-changed"].includes(
        value.operation,
      )
    )
      out.operation = value.operation;
  }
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
    "available",
    "busy",
    "configured",
    "recording",
    "immersive",
    "visible",
    "echoControlled",
    "trackMuted",
    "trackEnabled",
    "inputChanged",
    "outputChanged",
    "inputMatchesDefault",
    "noiseSuppressed",
    "systemAudioRunning",
    "interrupted",
    "preview",
    "visual",
    "hasCaption",
    "changed",
    "streamed",
    "call",
    "camera",
    "assist",
    "speakReplies",
    "voiceEnabled",
    "dictationActive",
    "ducked",
    "thinking",
    "wasPlaying",
    "includeUsage",
    "plannerPreempted",
  ])
    if (typeof value[key] === "boolean") out[key] = value[key];
  for (const key of [
    "httpStatus",
    "sampleRate",
    "channelCount",
    "replanCount",
    "dispatchedFrame",
    "observedFrame",
    "stepId",
    "dispatchFence",
    "captureFence",
    "tokenSpent",
    "tokenLimit",
    "tokenReserve",
    "plannerRounds",
    "admittedAt",
    "recoveryRounds",
    "volumeBefore",
    "volumeAfter",
    "durationMs",
    "timeoutMs",
    "attemptLimit",
    "failures",
    "reviewDurationMs",
    "reviewBudgetMs",
    "contextRefreshes",
    "reviewFailures",
    "guestCount",
    "queuedAudioMs",
    "queuedVadFrames",
    "emptyRetryCount",
    "retryDelayMs",
    "queuedVadMs",
    "queuedVadAgeMs",
    "vadScoreMs",
    "maxVadScoreMs",
    "vadScoreAgeMs",
    "queueMs",
    "exitCode",
    "count",
    "observations",
    "line",
    "column",
    "segment",
    "audioFrames",
    "chunk",
    "expectedChunk",
    "pendingBlocks",
    "sampleCount",
    "vadFrames",
    "quietMs",
    "completedCount",
    "uncertainCount",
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
    "schedulerYields",
    "captionChars",
    "emptyCount",
    "emptySegments",
    "webChars",
    "frame",
    "completed",
    "requested",
    "imageWidth",
    "imageHeight",
    "textLength",
    "segmentId",
    "textStart",
    "textEnd",
    "scheduledTextEnd",
    "captionTextEnd",
    "previousChars",
    "inkRevision",
    "options",
    "traceId",
    "interactionId",
    "goalId",
    "goalRevision",
    "contractVersion",
    "outputVersion",
    "progressVersion",
    "remainingCount",
    "outputId",
    "effectId",
    "questionId",
    "recordSequence",
    "speechId",
    "playbackId",
    "messageCount",
    "imageCount",
    "toolCount",
    "maxTokens",
    "sampleRate",
    "audioDurationMs",
    "evidenceAgeMs",
    "nativeStage",
    "nativeCode",
    "nativeCalls",
    "nativeSamples",
    "attempt",
  ])
    if (Number.isSafeInteger(value[key]) && Math.abs(value[key]) <= 1e9)
      out[key] = value[key];
  if (
    [
      "pending",
      "opened",
      "still-list",
      "uncertain",
      "complete",
      "continue",
      "partial",
      "blocked",
    ].includes(value.reviewOutcome)
  )
    out.reviewOutcome = value.reviewOutcome;
  const timing = numericFields(value.timing, timingKeys);
  const related = require("./interaction-trace").merge([
    value,
  ]).relatedInteractionIds;
  if (related) out.relatedInteractionIds = [...related];
  if (timing) out.timing = timing;
  if (event === "model-request" && value.usage)
    out.usage = require("./model-usage").cleanUsage(value.usage);
  const pointer = require("./pilot/pointer-receipt").pointerReceipt(
    value.pointer,
  );
  if (pointer) out.pointer = pointer;
  const scroll = require("./pilot/pointer-receipt").scrollReceipt(value.scroll);
  if (scroll) out.scroll = scroll;
  if (
    Array.isArray(value.clickPoint) &&
    value.clickPoint.length === 2 &&
    value.clickPoint.every((v) => Number.isFinite(v) && v >= 0 && v <= 1000)
  )
    out.clickPoint = value.clickPoint.map(Math.round);
  const code = safeCode(value.providerCode);
  if (code) out.providerCode = code;
  const requestId = safeRequestId(value.requestId);
  if (requestId) out.requestId = requestId;
  if (
    ["model-request", "model-payload"].includes(event) &&
    typeof value.modelName === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(value.modelName)
  )
    out.modelName = value.modelName;
  if (value.grounding && typeof value.grounding === "object") {
    const g = numericFields(value.grounding, groundingKeys) || {};
    if (Number.isFinite(value.grounding.confidence))
      g.confidence =
        Math.round(Math.min(1, Math.max(0, value.grounding.confidence)) * 100) /
        100;
    if (enums.groundSource.includes(value.grounding.source))
      g.source = value.grounding.source;
    for (const [field, allowed] of Object.entries({
      path: ["local", "expanded", "timeout"],
      localSource: ["attention", "planner"],
      wideningReason: ["slow-local", "local-shift", "local-miss"],
    }))
      if (allowed.includes(value.grounding[field]))
        g[field] = value.grounding[field];
    if (
      Array.isArray(value.grounding.box) &&
      value.grounding.box.length === 4 &&
      value.grounding.box.every(
        (n) => Number.isFinite(n) && n >= 0 && n <= 1000,
      )
    )
      g.box = value.grounding.box.map(Math.round);
    if (["navigation", "action"].includes(value.grounding.role))
      g.role = value.grounding.role;
    if (typeof value.grounding.label === "string")
      g.label = boundedText(value.grounding.label, 80);
    if (
      [
        "uncorroborated-shift",
        "ambiguous-votes",
        "conflicting-lanes",
        "grounding-timeout",
        "uncorroborated-zoom-shift",
      ].includes(value.grounding.rejection)
    )
      g.rejection = value.grounding.rejection;
    for (const [field, max] of [
      ["imageSize", 32768],
      ["grid", 4],
    ]) {
      const pair = value.grounding[field];
      if (
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair.every((v) => Number.isInteger(v) && v > 0 && v <= max)
      )
        g[field] = pair;
    }
    if (
      ["deadline", "quorum", "settled", "no-winner", "cancelled"].includes(
        value.grounding.budgetReason,
      )
    )
      g.budgetReason = value.grounding.budgetReason;
    if (typeof value.grounding.recovery === "boolean")
      g.recovery = value.grounding.recovery;
    if (value.grounding.refine && typeof value.grounding.refine === "object") {
      const refine = value.grounding.refine;
      const row = {
        ...(enums.cropState.includes(refine.state)
          ? { state: refine.state }
          : {}),
        ...(typeof refine.detail === "string" &&
        /^[a-z][a-z-]{0,39}$/i.test(refine.detail)
          ? { detail: refine.detail }
          : {}),
        ...(Number.isFinite(refine.found)
          ? { found: Math.min(16, Math.max(0, refine.found)) }
          : {}),
        ...(Number.isFinite(refine.confidence)
          ? {
              confidence:
                Math.round(Math.min(1, Math.max(0, refine.confidence)) * 100) /
                100,
            }
          : {}),
      };
      if (Object.keys(row).length) g.refine = row;
    }
    const original = numericFields(value.grounding.original, ["x", "y"]);
    if (original) g.original = original;
    if (Array.isArray(value.grounding.crops))
      g.crops = value.grounding.crops.slice(0, 16).flatMap((crop) => {
        if (!crop || typeof crop !== "object") return [];
        const row = {
          ...(Number.isInteger(crop.crop) ? { crop: crop.crop } : {}),
          ...(enums.cropState.includes(crop.state)
            ? { state: crop.state }
            : {}),
          ...(numericFields(crop, ["x", "y"]) || {}),
          ...(typeof crop.label === "string" && {
            label: boundedText(crop.label, 80),
          }),
          ...(["navigation", "action"].includes(crop.role) && {
            role: crop.role,
          }),
          ...(Number.isFinite(crop.confidence)
            ? {
                confidence:
                  Math.round(Math.min(1, Math.max(0, crop.confidence)) * 100) /
                  100,
              }
            : {}),
        };
        return Object.keys(row).length ? [row] : [];
      });
    if (Object.keys(g).length) out.grounding = g;
  }
  if (value.view && typeof value.view === "object") {
    const v = numericFields(value.view, viewKeys) || {};
    if (
      Array.isArray(value.view.cursor) &&
      value.view.cursor.length === 2 &&
      value.view.cursor.every(
        (n) => Number.isSafeInteger(n) && n >= 0 && n <= 1000,
      )
    )
      v.cursor = value.view.cursor;
    if (Object.keys(v).length) out.view = v;
  }
  if (value.media && typeof value.media === "object") {
    const m =
      numericFields(value.media, [
        "frames",
        "system",
        "score",
        "mic",
        "lag",
        "referenceAgeMs",
        "micAgeMs",
        "peak",
        "segments",
        "translated",
        "skipped",
        "dropped",
        "pending",
      ]) || {};
    for (const key of [
      "playing",
      "flowing",
      "speaking",
      "bleed",
      "nearEnd",
      "active",
    ])
      if (typeof value.media[key] === "boolean") m[key] = value.media[key];
    if (Object.keys(m).length) out.media = m;
  }
  if (event === "caption") {
    for (const key of [
      "sourceChars",
      "translationChars",
      "queued",
      "dropped",
      "spokenCount",
      "merged",
    ])
      if (Number.isSafeInteger(value[key]) && value[key] >= 0)
        out[key] = value[key];
  }
  if (event === "planner") {
    for (const [key, limit] of [
      ["commands", 800],
      ["answer", 400],
      ["detail", 400],
      ["modelName", 120],
    ]) {
      const text = boundedText(value[key], limit);
      if (text) out[key] = text;
    }
  }
  if (
    [
      "voice-final",
      "voice-transcript",
      "voice-partial",
      "sensor-input",
    ].includes(event)
  ) {
    const text = boundedText(value.text, 400);
    if (text) out.text = text;
  }
  if (event === "task") {
    const fastPath = boundedText(value.fastPath, 32);
    if (fastPath) out.fastPath = fastPath;
  }
  if (event === "switch") {
    for (const [key, limit] of [
      ["target", 48],
      ["app", 48],
      ["method", 32],
    ]) {
      const text = boundedText(value[key], limit);
      if (text) out[key] = text;
    }
  }
  if (event === "goal") {
    if (Number.isSafeInteger(value.goalId) && value.goalId >= 0)
      out.goalId = value.goalId;
    for (const [key, limit] of [
      ["operation", 16],
      ["status", 16],
    ]) {
      const text = boundedText(value[key], limit);
      if (text) out[key] = text;
    }
    if (
      Number.isSafeInteger(value.revision) &&
      value.revision >= 0 &&
      value.revision <= 1e6
    )
      out.goalRevision = value.revision;
    if (typeof value.uncertain === "boolean") out.uncertain = value.uncertain;
  }
  if (event === "task-route") {
    if (
      [
        "guest",
        "assist-off",
        "ignored",
        "question-followup",
        "read-only",
        "action",
      ].includes(value.routeReason)
    )
      out.routeReason = value.routeReason;
    if (
      [
        "new",
        "modify",
        "continue",
        "stack",
        "queue",
        "cancel",
        "interrupt",
        "ignore",
        "question",
        "conversation",
      ].includes(value.operation)
    )
      out.operation = value.operation;
    if (typeof value.actionEnabled === "boolean")
      out.actionEnabled = value.actionEnabled;
  }
  if (event === "voiceprint" || event === "voice-admission") {
    if (["standard", "relaxed"].includes(value.admissionMode))
      out.admissionMode = value.admissionMode;
    if (
      Number.isFinite(value.admissionThreshold) &&
      value.admissionThreshold >= 0 &&
      value.admissionThreshold <= 1
    )
      out.admissionThreshold =
        Math.round(value.admissionThreshold * 1000) / 1000;
    if (value.known !== false && typeof value.owner === "boolean")
      out.owner = value.owner;
    if (typeof value.known === "boolean") out.known = value.known;
    if (
      [
        "idle",
        "short",
        "quiet",
        "unenrolled",
        "unregistered",
        "unavailable",
        "failed",
        "stale",
        "budget",
        "matched",
        "mismatch",
        "guest",
      ].includes(value.identityReason)
    )
      out.identityReason = value.identityReason;
    if (Number.isFinite(value.score))
      out.score =
        Math.round(Math.min(1, Math.max(0, value.score)) * 1000) / 1000;
    if (
      Number.isFinite(value.seconds) &&
      value.seconds >= 0 &&
      value.seconds <= 60
    )
      out.seconds = Math.round(value.seconds * 10) / 10;
  }
  if (event === "gesture" && Number.isFinite(value.confidence))
    out.confidence =
      Math.round(Math.min(1, Math.max(0, value.confidence)) * 1000) / 1000;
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
  const status = error?.status ?? error?.httpStatus;
  const httpStatus =
    Number.isInteger(status) && status >= 400 && status <= 599
      ? status
      : Number(/\bHTTP\s+([45]\d\d)\b/i.exec(message)?.[1]);
  const providerCode = safeCode(error?.code);
  const requestId = safeRequestId(error?.requestId);
  const networkCode =
    error?.code ||
    error?.cause?.code ||
    /\b(UND_ERR_[A-Z_]+|E(?:CONNREFUSED|CONNRESET|NOTFOUND|TIMEDOUT|HOSTUNREACH|NETUNREACH|PIPE)|EAI_AGAIN)\b/.exec(
      message,
    )?.[1];
  const reason = httpStatus
    ? "http"
    : providerCode
      ? "stream-error"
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
              : error?.code === "SPEECH_VOICE_MISSING"
                ? "voice-missing"
                : /^(?:System speech synthesis|System speech failed|Invalid system speech audio)/.test(
                      message,
                    )
                  ? "synthesis-failed"
                  : /^System speech voice discovery/.test(message)
                    ? "voice-discovery-failed"
                    : /^Speech playback/.test(message)
                      ? "playback-failed"
                      : error?.finishReason === "length"
                        ? "output-limit"
                        : /^(?:The model response ended early\.|Inkling stream · incomplete stream)/.test(
                              message,
                            )
                          ? "incomplete-stream"
                          : /^(?:The model sent an invalid response|Inkling stream ·)/.test(
                                message,
                              )
                            ? "invalid-response"
                            : /^(?:Invalid |Unsupported action|Expected |Use a complete HTTP|Use a website address|Use only the exact fields|The open steps)/.test(
                                  message,
                                )
                              ? "invalid-plan"
                              : undefined;
  return fields({
    localSpeechCode: error?.code,
    localSpeechMode: error?.localSpeechMode,
    spawnCode: error?.spawnCode,
    exitCode: error?.exitCode,
    processSignal: error?.processSignal,
    ...(httpStatus ? { httpStatus } : {}),
    networkCode,
    providerCode,
    requestId,
    finishReason: error?.finishReason,
    protocolStage: error?.protocolStage,
    audioReason: error?.audioReason,
    audioFailure: error?.audioFailure,
    audioContextState: error?.audioContextState,
    chunk: error?.chunk,
    expectedChunk: error?.expectedChunk,
    pendingBlocks: error?.pendingBlocks,
    sampleRate: error?.sampleRate,
    sampleCount: error?.sampleCount,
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
    return [
      {
        time: r.time,
        session: r.session,
        event: r.event,
        ...fields(r, r.event),
      },
    ];
  });
}

// Resident eyes can emit many POSTs per minute. Their snapshots must not
// rotate away foreground transcripts, questions or planner input/output.
function backgroundRecord(value = {}) {
  return (
    ["screen", "camera"].includes(value.interactionSource) ||
    value.event === "perception" ||
    value.event === "desktop-attention" ||
    (value.event === "sensor-input" &&
      ["screen", "camera", "system"].includes(value.channel))
  );
}

const maxFrameBytes = 40000;
const maxFrames = 8;
const framePattern = /^[A-Za-z0-9+/]+={0,2}$/;

function cleanFrames(frames) {
  return (Array.isArray(frames) ? frames : [])
    .slice(-maxFrames)
    .flatMap((f) => {
      if (!f || typeof f.image !== "string") return [];
      if (f.image.length > maxFrameBytes || !framePattern.test(f.image))
        return [];
      const frame =
        Number.isInteger(f.frame) && f.frame >= 0 ? f.frame : undefined;
      return [
        {
          time: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(f.time)
            ? f.time
            : undefined,
          session: /^[a-f0-9-]{36}$/.test(f.session) ? f.session : undefined,
          frame,
          image: f.image,
        },
      ];
    });
}

// Persisted outbox files are untrusted too. Rebuild a report from the same
// allowlist on every upload; never upload an arbitrary file from userData.
function sanitizeBundle(buffer) {
  const report = JSON.parse(
    // Includes three additional bounded ASR metadata rotations. Keep a hard
    // decompression limit; upload still enforces its compressed-byte budget.
    gunzipSync(buffer, { maxOutputLength: maxBundleJsonBytes }),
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
      frames: cleanFrames(report.frames),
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
  maxBytes = 512 * 1024,
}) {
  const enabled = build.channel === "internal";
  const session = randomUUID();
  const file = path.join(directory, "diagnostics.jsonl");
  const files = [file + ".2", file + ".1", file];
  // Large request snapshots cannot evict the voice/input/Goal timeline.
  const payloadFile = path.join(directory, "model-payloads.jsonl");
  const payloadFiles = [payloadFile + ".2", payloadFile + ".1", payloadFile];
  // Stage receipts must not rotate away transcripts/Goals. Bound their own
  // retention and re-allowlist them through the SAME private upload pipeline.
  const asrBytes = Math.min(maxBytes, 128 * 1024);
  const asrFile = path.join(directory, "local-asr.jsonl");
  const asrFiles = [asrFile + ".2", asrFile + ".1", asrFile];
  const backgroundBytes = Math.min(maxBytes, 64 * 1024);
  const backgroundFile = path.join(directory, "perception-events.jsonl");
  const backgroundPayloadFile = path.join(
    directory,
    "perception-payloads.jsonl",
  );
  const backgroundFiles = [
    backgroundFile + ".2",
    backgroundFile + ".1",
    backgroundFile,
  ];
  const backgroundPayloadFiles = [
    backgroundPayloadFile + ".2",
    backgroundPayloadFile + ".1",
    backgroundPayloadFile,
  ];
  const frameFile = path.join(directory, "frames.jsonl");
  let frames = [];
  let available = false;
  let recordSequence = 0;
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
      if (fs.existsSync(frameFile)) {
        try {
          const stored = fs.readFileSync(frameFile, "utf8");
          frames = cleanFrames(
            stored
              .split("\n")
              .filter(Boolean)
              .flatMap((line) => {
                try {
                  return [JSON.parse(line)];
                } catch {
                  return [];
                }
              }),
          );
        } catch {}
      }
      available = true;
    } catch {}
  }
  function record(event, value) {
    if (!available || !events.has(event)) return;
    // Stamp at ENTRY, before sanitizing a large model payload or writing a
    // file. This is host receipt time, not a made-up device/provider time.
    const wallTimeMs = Date.now();
    const monotonicMs = Math.round(performance.now());
    const sequence = ++recordSequence;
    try {
      const background = backgroundRecord({ ...value, event });
      const target =
        event === "local-asr"
          ? asrFile
          : background
            ? event === "model-payload"
              ? backgroundPayloadFile
              : backgroundFile
            : event === "model-payload"
              ? payloadFile
              : file;
      const rotation =
        event === "local-asr"
          ? asrFiles
          : background
            ? event === "model-payload"
              ? backgroundPayloadFiles
              : backgroundFiles
            : event === "model-payload"
              ? payloadFiles
              : files;
      const limit =
        event === "local-asr"
          ? asrBytes
          : background
            ? backgroundBytes
            : maxBytes;
      const line =
        JSON.stringify({
          time: new Date(wallTimeMs).toISOString(),
          session,
          event,
          ...fields(value, event),
          recordSequence: sequence,
          // One MAIN-process clock, not renderer/device/provider timestamps.
          monotonicMs,
          wallTimeMs,
          clockSession: require("./system-clock").clockSession,
        }) + "\n";
      if (
        fs.existsSync(target) &&
        fs.statSync(target).size + Buffer.byteLength(line) > limit
      ) {
        fs.rmSync(rotation[0], { force: true });
        if (fs.existsSync(rotation[1])) fs.renameSync(rotation[1], rotation[0]);
        fs.renameSync(target, rotation[1]);
      }
      fs.appendFileSync(target, line, { mode: 0o600 });
      fs.chmodSync(target, 0o600);
    } catch {
      if (!["model-payload", "local-asr"].includes(event)) available = false;
    }
  }
  function frame(value) {
    if (!available || !value || typeof value.image !== "string") return;
    const image = value.image.startsWith("data:image/jpeg;base64,")
      ? value.image.slice("data:image/jpeg;base64,".length)
      : value.image;
    const row = {
      time: new Date().toISOString(),
      session,
      frame: Number.isInteger(value.frame) ? value.frame : undefined,
      image,
    };
    const [clean] = cleanFrames([row]);
    if (!clean) return;
    frames.push(clean);
    if (frames.length > maxFrames) frames.splice(0, frames.length - maxFrames);
    try {
      fs.writeFileSync(
        frameFile,
        frames.map((item) => JSON.stringify(item)).join("\n") + "\n",
        { mode: 0o600 },
      );
    } catch {}
  }
  function bundle() {
    if (!enabled || !available)
      throw Error("Local diagnostics are unavailable.");
    // Re-allowlist at export, including older files. Never include userData or
    // arbitrary adjacent files. Each file is bounded even if edited externally.
    const records = [];
    for (const name of [
      ...files,
      ...payloadFiles,
      ...asrFiles,
      ...backgroundFiles,
      ...backgroundPayloadFiles,
    ]) {
      if (!fs.existsSync(name)) continue;
      const stat = fs.lstatSync(name);
      const limit = asrFiles.includes(name)
        ? asrBytes
        : [...backgroundFiles, ...backgroundPayloadFiles].includes(name)
          ? backgroundBytes
          : maxBytes;
      if (!stat.isFile() || stat.size > limit) continue;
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
            ...fields(r, r.event),
          });
        } catch {}
      }
    }
    records.sort(
      (a, b) =>
        a.time.localeCompare(b.time) ||
        (a.session === b.session
          ? (a.recordSequence || 0) - (b.recordSequence || 0)
          : 0),
    );
    return gzipSync(
      JSON.stringify({
        ...metadata,
        exportedAt: new Date().toISOString(),
        records,
        frames: cleanFrames(frames),
      }),
    );
  }
  return {
    enabled,
    directory,
    record,
    frame,
    bundle,
    info: () => ({ enabled, available, build }),
  };
}

module.exports = {
  createDiagnostics,
  fields,
  errorFields,
  sanitizeBundle,
  maxBundleJsonBytes,
  maxBundleBytes,
};
