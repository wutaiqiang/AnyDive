const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { gunzipSync } = require("node:zlib");
const {
  createDiagnostics,
  errorFields,
  sanitizeBundle,
} = require("../app/diagnostics");
const { normalizeBuild } = require("../app/build-info");
const { buildInfo } = require("../scripts/build-info");
function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-diagnostics-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return createDiagnostics({
    directory: path.join(root, "diagnostics"),
    build: normalizeBuild({
      channel: "internal",
      tag: "internal-macos-20261220.3",
    }),
    version: "0.1.0",
    ...options,
  });
}
const unpack = (d) => JSON.parse(gunzipSync(d.bundle()).toString());
test("isolated AX failure diagnostics retain timing and exit code without native reports", (t) => {
  const d = fixture(t);
  d.record("native-access", {
    stage: "action",
    state: "failed",
    reason: "native-helper-exit",
    exitCode: 5,
    durationMs: 29,
    report: "PRIVATE",
    stderr: "PRIVATE",
    target: "PRIVATE",
  });
  const row = unpack(d).records[0];
  assert.equal(row.event, "native-access");
  assert.equal(row.reason, "native-helper-exit");
  assert.equal(row.exitCode, 5);
  assert.equal(row.durationMs, 29);
  assert(!JSON.stringify(row).includes("PRIVATE"));
});
test("task handoff telemetry retains provenance and progress counts, not task payloads", (t) => {
  const d = fixture(t);
  d.record("task-handoff", {
    state: "saved",
    reason: "settings",
    goalId: 4,
    goalRevision: 2,
    completed: 7,
    count: 3,
    taskMemory: { secret: "PRIVATE" },
    conversation: "PRIVATE",
    key: "PRIVATE",
  });
  const row = unpack(d).records.find((r) => r.event === "task-handoff");
  assert.equal(row?.state, "saved");
  assert.equal(row.goalId, 4);
  assert.equal(row.completed, 7);
  assert.equal(row.count, 3);
  assert(!JSON.stringify(row).includes("PRIVATE"));
});
test("attention and deliberation telemetry survive sanitization without images or handbook content", (t) => {
  const d = fixture(t);
  d.record("task-feedback", {
    taskPhase: "loop",
    loopLane: "execution",
    loopState: "advised",
    attentionMode: "detail",
    frame: 9,
    image: "PRIVATE",
    handbook: ["PRIVATE"],
  });
  d.record("model-request", {
    requestProfile: "deliberate",
    state: "started",
    messages: [{ content: "PRIVATE" }],
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].attentionMode, "detail");
  assert.equal(rows[0].loopState, "advised");
  assert.equal(rows[0].frame, 9);
  assert.equal(rows[1].requestProfile, "deliberate");
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});
test("task reconciliation and output receipts survive export without source text", (t) => {
  const d = fixture(t);
  d.record("task-feedback", {
    taskPhase: "output",
    taskKind: "reading",
    contractVersion: 3,
    outputVersion: 2,
    outputId: 1,
    outputState: "delivered",
    outputChannel: "text",
    evidence: "PRIVATE source content",
    text: "PRIVATE spoken text",
  });
  const row = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records[0];
  assert.equal(row.taskPhase, "output");
  assert.equal(row.taskKind, "reading");
  assert.equal(row.contractVersion, 3);
  assert.equal(row.outputVersion, 2);
  assert.equal(row.outputId, 1);
  assert.equal(row.outputState, "delivered");
  assert.equal(row.outputChannel, "text");
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE/);
});
test("step recovery, temporary participants and speech coverage survive sanitization without private content", (t) => {
  const d = fixture(t);
  d.record("step-feedback", {
    reason: "step-page-changed",
    contextRefreshes: 1,
    reviewBudgetMs: 8000,
    evidence: "PRIVATE",
  });
  d.record("voice-admission", {
    role: "guest",
    known: true,
    owner: false,
    identityReason: "unregistered",
    guestCount: 2,
    embedding: [1, 2, 3],
    text: "PRIVATE",
  });
  d.record("voice-playback", {
    audioPhase: "text-progress",
    state: "playing",
    segmentId: 2,
    textStart: 8,
    textEnd: 16,
    textLength: 20,
    scheduledTextEnd: 16,
    captionTextEnd: 8,
    text: "PRIVATE",
  });
  d.record("ui", { state: "parked", reason: "snapshot" });
  const records = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(records[0].reason, "step-page-changed");
  assert.equal(records[0].contextRefreshes, 1);
  assert.equal(records[1].identityReason, "unregistered");
  assert.equal(records[1].guestCount, 2);
  assert.equal(records[2].audioPhase, "text-progress");
  assert.equal(records[2].segmentId, 2);
  assert.equal(records[2].textStart, 8);
  assert.equal(records[2].textEnd, 16);
  assert.equal(records[2].captionTextEnd, 8);
  assert.equal(records[3].reason, "snapshot");
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE|embedding/);
});
test("local ASR phases and stalled-worker snapshots survive export without audio, paths or text", (t) => {
  const d = fixture(t);
  const asr = {
    phase: "feed",
    state: "started",
    lane: "microphone",
    workerId: 3,
    generation: 2,
    segmentId: 8,
    queueMs: 33,
    maxQueueMs: 85,
    progressAgeMs: 8100,
    pendingPackets: 24,
    pendingAudioMs: 480,
    oldestPacketMs: 7999,
    endWaitMs: 8001,
    fedAudioMs: 800,
    runtimeVersion: "0.4.4",
    mlxVersion: "0.30.6",
    backend: "mlx",
    captionChars: 0,
    final: false,
    reusePrefix: true,
    pcm: "PRIVATE",
    text: "PRIVATE",
    path: "/PRIVATE",
    message: "PRIVATE",
    config: { key: "PRIVATE" },
    unknown: 4,
  };
  d.record("local-asr", {
    source: "qwen3-asr",
    interactionId: 9,
    asr,
    text: "PRIVATE",
  });
  d.record("voice-segment", {
    state: "retry",
    reason: "recognition-timeout",
    asr,
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records[0].asr.progressAgeMs, 8100);
  assert.equal(report.records[0].asr.pendingAudioMs, 480);
  assert.equal(report.records[0].interactionId, 9);
  assert.equal(report.records[1].reason, "recognition-timeout");
  assert.equal(report.records[1].asr.phase, "feed");
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|unknown/);
  const { cleanASR } = require("../app/local-asr-diagnostics");
  assert.deepEqual(
    cleanASR({
      phase: "PRIVATE",
      durationMs: Infinity,
      queueMs: -1,
      runtimeVersion: "/PRIVATE",
      text: "PRIVATE",
    }),
    undefined,
  );
});
test("ASR telemetry has bounded separate rotation and cannot evict foreground transcripts", (t) => {
  const d = fixture(t, { maxBytes: 4096 });
  d.record("voice-transcript", { interactionId: 1, text: "保留这条指令" });
  for (let i = 0; i < 160; i++)
    d.record("local-asr", {
      source: "qwen3-asr",
      interactionId: 1,
      asr: {
        phase: "feed",
        state: "completed",
        workerId: 1,
        step: i,
        durationMs: 400,
        lane: "microphone",
      },
    });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert(rows.some((r) => r.text === "保留这条指令"));
  assert(rows.some((r) => r.event === "local-asr" && r.asr.step === 159));
  assert(rows.filter((r) => r.event === "local-asr").length < 160);
  assert(fs.existsSync(path.join(d.directory, "local-asr.jsonl.2")));
  assert(
    fs
      .readdirSync(d.directory)
      .every((f) => fs.statSync(path.join(d.directory, f)).size <= 4096),
  );
});
test("request cache/latency counters survive upload without raw provider fields", (t) => {
  const d = fixture(t);
  d.record("model-request", {
    state: "completed",
    timing: { queue: 12, headers: 300, firstToken: 400, total: 500 },
    usage: {
      input: 400,
      output: 30,
      cached: 128,
      cacheReported: true,
      credential: "SECRET",
      prompt: "PRIVATE",
    },
  });
  d.record("model-request", {
    state: "completed",
    usage: { cacheReported: false },
  });
  const rows = unpack(d).records.filter((r) => r.event === "model-request");
  assert.deepEqual(rows[0].usage, {
    input: 400,
    output: 30,
    cached: 128,
    cacheReported: true,
  });
  assert.deepEqual(rows[1].usage, { cacheReported: false });
  assert.equal(rows[0].timing.firstToken, 400);
});
test("duck evidence and task budgets survive the complete upload sanitization", (t) => {
  const d = fixture(t);
  d.record("duck", {
    state: "started",
    reason: "near-end-probe",
    volumeBefore: 70,
    volumeAfter: 3,
  });
  d.record("voice-admission", {
    emptyRetryCount: 2,
    retryDelayMs: 500,
    media: {
      nearEnd: true,
      mic: 84,
      score: 600,
      lag: 64,
      referenceAgeMs: 20,
      micAgeMs: 10,
      rawAudio: "PRIVATE",
    },
  });
  d.record("task", {
    state: "paused",
    reason: "task-token-budget",
    tokenSpent: 260000,
    tokenLimit: 250000,
    plannerRounds: 18,
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records[0].reason, "near-end-probe");
  assert.equal(report.records[0].volumeBefore, 70);
  assert.equal(report.records[0].volumeAfter, 3);
  assert.equal(report.records[1].emptyRetryCount, 2);
  assert.equal(report.records[1].retryDelayMs, 500);
  assert.deepEqual(report.records[1].media, {
    nearEnd: true,
    mic: 84,
    score: 600,
    lag: 64,
    referenceAgeMs: 20,
    micAgeMs: 10,
  });
  assert.equal(report.records[2].tokenSpent, 260000);
  assert.equal(report.records[2].tokenLimit, 250000);
  assert.equal(report.records[2].plannerRounds, 18);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});

test("continuous eyes cannot evict a foreground transcript or its POST payload", (t) => {
  const d = fixture(t, { maxBytes: 4096 });
  const payload = require("../app/model-payload").sanitizePayload;
  d.record("voice-transcript", {
    interactionSource: "voice",
    text: "点开他",
    interactionId: 7,
  });
  d.record("model-payload", {
    interactionSource: "voice",
    traceId: 8,
    state: "request",
    requestBody: payload(
      { messages: [{ role: "user", content: "点开他" }] },
      "request",
    ),
  });
  for (let i = 0; i < 100; i++) {
    d.record("perception", {
      interactionSource: "screen",
      summary: "屏幕摘要".repeat(60),
    });
    d.record("model-payload", {
      interactionSource: "screen",
      traceId: 100 + i,
      state: "request",
      requestBody: payload(
        { messages: [{ role: "user", content: "屏幕上下文".repeat(60) }] },
        "request",
      ),
    });
  }
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert(rows.some((r) => r.text === "点开他"));
  assert(rows.some((r) => r.traceId === 8));
  assert(fs.existsSync(path.join(d.directory, "perception-payloads.jsonl.2")));
  assert(fs.existsSync(path.join(d.directory, "perception-events.jsonl.2")));
  assert(
    fs
      .readdirSync(d.directory)
      .every((n) => fs.statSync(path.join(d.directory, n)).size <= 4096),
  );
});

test("camera marker dispatch, renderer visibility and failure remain distinct through upload", (t) => {
  const d = fixture(t);
  for (const [state, reason] of [
    ["dispatched"],
    ["shown"],
    ["hidden", "tracking-lost"],
    ["failed", "render-timeout"],
  ])
    d.record("location-hint", {
      state,
      reason,
      markerId: 12,
      surface: "call",
      pixels: "PRIVATE",
    });
  d.record("voice-segment", {
    state: "retry",
    reason: "audio-backlog",
    queuedAudioMs: 5020,
    completedCount: 3,
    speechPhase: "awaiting-final",
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.deepEqual(
    rows.slice(0, 4).map((r) => r.state),
    ["dispatched", "shown", "hidden", "failed"],
  );
  assert(rows.slice(0, 4).every((r) => r.markerId === 12));
  assert.equal(rows[3].reason, "render-timeout");
  assert.equal(rows[4].queuedAudioMs, 5020);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});
test("independent navigation feedback survives the diagnostic event allowlist", (t) => {
  const d = fixture(t);
  d.record("navigation-feedback", {
    interactionId: 7,
    goalId: 3,
    goalRevision: 2,
    frame: 18,
    attempt: 1,
    stage: "action",
    state: "unverified",
    reason: "still-list",
    label: "PRIVATE_TARGET",
    image: "PRIVATE_PIXELS",
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, "navigation-feedback");
  assert.equal(rows[0].frame, 18);
  assert.equal(rows[0].reason, "still-list");
  assert.equal(rows[0].attempt, 1);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_/);
});
test("eye-authorized correction and ambiguous scroll review reasons survive upload", (t) => {
  const d = fixture(t);
  d.record("navigation-feedback", {
    reason: "fresh-target-correction",
    state: "retry",
    attempt: 2,
    plannerPreempted: true,
  });
  d.record("action", {
    action: "scroll",
    reason: "independent-scroll-review",
    state: "completed",
    scrollResult: "moved",
    durationMs: 320,
  });
  d.record("action", {
    action: "click",
    reason: "target-preflight",
    state: "prepared",
    frame: 3,
    durationMs: 280,
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].reason, "fresh-target-correction");
  assert.equal(rows[0].plannerPreempted, true);
  assert.equal(rows[1].reason, "independent-scroll-review");
  assert.equal(rows[1].scrollResult, "moved");
  assert.equal(rows[1].durationMs, 320);
  assert.equal(rows[2].reason, "target-preflight");
  assert.equal(rows[2].state, "prepared");
  assert.equal(rows[2].frame, 3);
});
test("unconfirmed navigation distinguishes failed review, actual clicks and replans after sanitizing", (t) => {
  const d = fixture(t);
  d.record("navigation-feedback", {
    reason: "navigation-review-failed",
    state: "failed",
    stage: "model",
    frame: 8,
    attempt: 1,
    reviewOutcome: "uncertain",
    label: "PRIVATE_TARGET",
  });
  d.record("navigation-feedback", {
    reason: "navigation-unconfirmed",
    state: "paused",
    attempt: 1,
    replanCount: 3,
    dispatchedFrame: 7,
    observedFrame: 8,
    reviewOutcome: "uncertain",
    image: "PRIVATE_PIXELS",
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].reason, "navigation-review-failed");
  assert.equal(rows[1].reason, "navigation-unconfirmed");
  assert.equal(rows[1].attempt, 1);
  assert.equal(rows[1].replanCount, 3);
  assert.equal(rows[1].dispatchedFrame, 7);
  assert.equal(rows[1].observedFrame, 8);
  assert.equal(rows[1].reviewOutcome, "uncertain");
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_/);
});
test("perception lineage and bounded notes survive export without route secrets or image bytes", (t) => {
  const d = fixture(t);
  d.record("sensor-input", {
    inputId: 7,
    channel: "microphone",
    phase: "partial",
    text: "select the second card",
    wallTime: 1700000000000,
    rawAudio: "SECRET",
  });
  d.record("perception", {
    laneSource: "screen",
    state: "completed",
    frame: 3,
    contextKey: "a".repeat(24),
    frameHash: "b".repeat(24),
    inputIds: [7],
    capturedAt: 123,
    analyzedAt: 600,
    contextMatched: false,
    frameAgeMs: 477,
    circuitOpen: true,
    retryAfterMs: 30000,
    failures: 3,
    wallTime: 1700000000000,
    summary: "a page of cards",
    facts: ["second card"],
    sceneFacts: ["sidebar headline"],
    uncertainty: "",
    route: { key: "SECRET" },
    image: "SECRET",
    sourceKey: "SECRET",
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records[0].inputId, 7);
  assert.equal(report.records[0].phase, "partial");
  assert.ok(report.records[0].time);
  assert.deepEqual(report.records[1].inputIds, [7]);
  assert.equal(report.records[1].capturedAt, 123);
  assert.equal(report.records[1].summary, "a page of cards");
  assert.deepEqual(report.records[1].sceneFacts, ["sidebar headline"]);
  assert.equal(report.records[1].contextMatched, false);
  assert.equal(report.records[1].frameAgeMs, 477);
  assert.equal(report.records[1].circuitOpen, true);
  assert.equal(report.records[1].retryAfterMs, 30000);
  assert.equal(report.records[1].failures, 3);
  assert.doesNotMatch(JSON.stringify(report), /SECRET/);
});
test("storage and app presence survive export without raw signing output or credentials", (t) => {
  const d = fixture(t);
  d.record("local-storage", {
    storageBackend: "local-vault",
    state: "unavailable",
    nativeCode: -25308,
    durationMs: 100,
    key: "PRIVATE",
    message: "PRIVATE",
  });
  d.record("app-presence", {
    presenceComponent: "tray",
    state: "ready",
    signatureKind: "adhoc",
    executable: "PRIVATE",
    authority: "PRIVATE",
    CDHash: "PRIVATE",
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records.length, 2);
  assert.equal(report.records[0].storageBackend, "local-vault");
  assert.equal(report.records[0].nativeCode, -25308);
  assert.equal(report.records[1].presenceComponent, "tray");
  assert.equal(report.records[1].signatureKind, "adhoc");
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});
test("voice readiness records survive upload sanitization without settings secrets", (t) => {
  const d = fixture(t);
  d.record("voice-check", {
    state: "unavailable",
    stage: "voice-check",
    source: "macos",
    online: false,
    available: true,
    onDevice: false,
    supported: true,
    voiceEnabled: true,
    dictationActive: true,
    busy: true,
    call: true,
    locale: "zh-CN",
    key: "PRIVATE_KEY",
    base: "PRIVATE_URL",
    localSpeech: { modelDir: "PRIVATE_PATH" },
  });
  d.record("error", {
    state: "failed",
    stage: "voice-check",
    source: "macos",
    errorKind: "Error",
    message: "PRIVATE_MESSAGE",
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records.length, 2);
  const row = report.records[0];
  assert.equal(row.event, "voice-check");
  assert.equal(row.stage, "voice-check");
  assert.equal(row.onDevice, false);
  assert.equal(row.available, true);
  assert.equal(row.online, false);
  assert.equal(row.busy, true);
  assert.equal(row.call, true);
  assert.equal(row.locale, "zh-CN");
  assert.equal(report.records[1].stage, "voice-check");
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});
test("drawing lifecycle survives sanitization without storing paths or lettering", (t) => {
  const d = fixture(t);
  for (const state of [
    "started",
    "ready",
    "completed",
    "removed",
    "cancelled",
    "failed",
  ])
    d.record("ink", {
      state,
      action: "art",
      shape: "letters",
      surface: "screen",
      inkRevision: 8,
      count: 26,
      text: "PRIVATE LETTERS",
      paths: "PRIVATE PATHS",
    });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records.length, 6);
  assert(
    report.records.every(
      (r) => r.inkRevision === 8 && r.count === 26 && r.shape === "letters",
    ),
  );
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});
test("identity routing survives sanitization without recording speaker names or embeddings", (t) => {
  const d = fixture(t);
  d.record("voice-final", {
    role: "guest",
    speaker: "PRIVATE NAME",
    embedding: [1, 2],
  });
  d.record("ink", { state: "rejected", reason: "owner-only", role: "guest" });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert(report.records.every((r) => r.role === "guest"));
  assert.equal(report.records[1].reason, "owner-only");
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|embedding/);
});

test("structured model and speech decisions survive both sanitizer passes without vendor messages", (t) => {
  const d = fixture(t);
  const id = "01234567-89ab-cdef-0123-456789abcdef";
  const error = Object.assign(Error("PRIVATE_PROMPT SECRET_KEY"), {
    code: "InvalidParameter",
    requestId: id,
  });
  d.record("model-request", {
    state: "failed",
    stage: "model",
    traceId: 42,
    httpStatus: 200,
    modelName: "qwen3.8-flash",
    imageCount: 2,
    ...errorFields(error),
    body: "PRIVATE_BODY",
    headers: "SECRET_KEY",
  });
  d.record("speech-preference", {
    state: "saved",
    speakReplies: false,
    voiceEnabled: true,
    dictationActive: true,
    reason: "stop-button",
  });
  d.record("narration", {
    state: "skipped",
    reason: "muted",
    speakReplies: false,
    voiceEnabled: true,
    dictationActive: true,
  });
  d.record("turn-interrupt", {
    state: "cancelled",
    reason: "user-input",
    speakReplies: true,
    voiceEnabled: true,
  });
  d.record("model-request", {
    providerCode: "SECRET_KEY",
    requestId: "PRIVATE_REQUEST",
    modelName: "PRIVATE HOST TOKEN",
    message: "PRIVATE_ERROR",
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records[0].providerCode, "InvalidParameter");
  assert.equal(report.records[0].requestId, id);
  assert.equal(report.records[0].httpStatus, 200);
  assert.equal(report.records[0].traceId, 42);
  assert.equal(report.records[1].speakReplies, false);
  assert.equal(report.records[2].reason, "muted");
  assert.equal(report.records[3].voiceEnabled, true);
  assert.equal(report.records[4].providerCode, undefined);
  assert.equal(report.records[4].requestId, undefined);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|SECRET/);
});

test("speech stage and stop diagnostics survive upload sanitization without content", (t) => {
  const d = fixture(t);
  d.record("voice-segment", {
    stage: "vad",
    state: "ended",
    reason: "silence",
    speechPhase: "awaiting-final",
    segment: 1,
    audioFrames: 80,
    vadFrames: 50,
    quietMs: 576,
    count: 1,
    completedCount: 0,
    hasCaption: true,
    text: "private speech",
    pcm: "private audio",
  });
  d.record("voice-stop", {
    state: "cancelled",
    reason: "stop-button",
    speechPhase: "awaiting-final",
    hasCaption: true,
  });
  d.record("voice-stop", {
    reason: "private renderer input",
    speechPhase: "private input",
    audioFrames: "private audio",
  });
  d.record("voice-stop", { reason: "preview", state: "preview" });
  const uploaded = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.deepEqual(uploaded.records, unpack(d).records);
  assert.equal(uploaded.records[0].quietMs, 576);
  assert.equal(uploaded.records[0].segment, 1);
  assert.equal(uploaded.records[0].hasCaption, true);
  assert.equal(uploaded.records[1].reason, "stop-button");
  assert.equal(uploaded.records[2].reason, undefined);
  assert.equal(uploaded.records[3].state, "preview");
  assert.equal(uploaded.records[3].reason, "preview");
  assert.doesNotMatch(JSON.stringify(uploaded), /private/);
});

test("voice diagnostics retain playback mode and interruption but never audio or transcript", (t) => {
  const d = fixture(t);
  d.record("voice-playback", {
    state: "playing",
    echoControlled: true,
    locale: "zh-CN",
    supported: true,
    voiceName: "private voice name",
    audio: [1, 2, 3],
    transcript: "private words",
  });
  d.record("voice-playback", { state: "cancelled", interrupted: true });
  const report = unpack(d);
  assert.equal(report.records[0].echoControlled, true);
  assert.equal(report.records[0].locale, "zh-CN");
  assert.equal(report.records[0].supported, true);
  assert.equal(report.records[0].voiceName, undefined);
  assert.equal(report.records[1].interrupted, true);
  assert(!JSON.stringify(report).includes("private words"));
  assert.equal(report.records[0].audio, undefined);
});

test("narration omission reasons and reply kinds survive export without model wording", (t) => {
  const d = fixture(t);
  d.record("task", { replyKind: "answer", text: "private reply" });
  d.record("voice-playback", {
    state: "skipped",
    reason: "speech-in-progress",
    text: "private reply",
  });
  d.record("voice-context", {
    source: "macos",
    count: 12,
    text: "private reply",
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records[0].replyKind, "answer");
  assert.equal(report.records[1].reason, "speech-in-progress");
  assert.equal(report.records[1].state, "skipped");
  assert.equal(report.records[2].source, "macos");
  assert.equal(report.records[2].count, 12);
  assert(!JSON.stringify(report).includes("private reply"));
});

test("app switch diagnostics keep method, target and app without free text", (t) => {
  const d = fixture(t);
  d.record("switch", {
    state: "started",
    method: "spotlight",
    target: "微信",
    app: "Microsoft Edge",
  });
  d.record("switch", {
    state: "fallback",
    method: "launchservices",
    target: "微信",
    app: "Microsoft Edge",
    transcript: "private words",
  });
  d.record("switch", {
    state: "completed",
    method: "spotlight",
    target: "微信",
    app: "微信",
  });
  const report = unpack(d);
  assert.deepEqual(
    report.records.map(({ state, method, target, app }) => ({
      state,
      method,
      target,
      app,
    })),
    [
      {
        state: "started",
        method: "spotlight",
        target: "微信",
        app: "Microsoft Edge",
      },
      {
        state: "fallback",
        method: "launchservices",
        target: "微信",
        app: "Microsoft Edge",
      },
      { state: "completed", method: "spotlight", target: "微信", app: "微信" },
    ],
  );
  assert(!JSON.stringify(report).includes("private words"));
});

test("diagnostics persist across launches and export only allowlisted fields and Apple error codes", (t) => {
  const d = fixture(t);
  const secret = "private-token-and-dictated-words";
  d.record("apple-error", {
    source: "macos",
    locale: "zh-CN",
    details: [
      { domain: "kAFAssistantErrorDomain", code: 1101, message: secret },
      { domain: secret, code: 42 },
    ],
    key: secret,
    transcript: secret,
    url: secret,
    path: secret,
  });
  d.record("permissions", {
    input: "allow",
    mic: "settings",
    screen: "restricted",
    detail: secret,
  });
  const restarted = createDiagnostics({
    directory: d.directory,
    build: normalizeBuild({ channel: "internal" }),
    version: "0.1.0",
  });
  restarted.record("start");
  const report = unpack(restarted);
  assert.equal(report.records.length, 3);
  assert.notEqual(report.records[0].session, report.records[2].session);
  assert.deepEqual(report.records[0].details, [
    { domain: "kAFAssistantErrorDomain", code: 1101 },
  ]);
  assert.equal(JSON.stringify(report).includes(secret), false);
  assert.equal(JSON.stringify(report).includes(d.directory), false);
  assert.equal(
    fs
      .readFileSync(path.join(d.directory, "diagnostics.jsonl"), "utf8")
      .includes(secret),
    false,
  );
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(d.directory).mode & 0o777, 0o700);
    assert.equal(
      fs.statSync(path.join(d.directory, "diagnostics.jsonl")).mode & 0o777,
      0o600,
    );
  }
});

test("rotation bounds disk use and export sanitizes old logs again", (t) => {
  const d = fixture(t, { maxBytes: 1024 });
  for (let i = 0; i < 100; i++) d.record("voice-final", { count: i });
  const names = fs.readdirSync(d.directory);
  assert.equal(names.length, 3);
  assert.ok(
    names.every(
      (name) => fs.statSync(path.join(d.directory, name)).size <= 1024,
    ),
  );
  const report = unpack(d);
  assert.ok(report.records.length < 100);
  assert.equal(report.records.at(-1).count, 99);
  const malicious = {
    ...report.records.at(-1),
    key: "secret",
    transcript: "private",
    provider: "private",
    details: [{ domain: "unknown-private", code: 1 }],
  };
  fs.writeFileSync(
    path.join(d.directory, "diagnostics.jsonl"),
    JSON.stringify(malicious),
  );
  fs.writeFileSync(path.join(d.directory, "preferences.json"), "private");
  const exported = JSON.stringify(unpack(d));
  assert.equal(exported.includes("secret"), false);
  assert.equal(exported.includes("private"), false);
});

test("production disables diagnostics and incomplete internal manifests cannot enable uploads", (t) => {
  assert.equal(buildInfo({}).channel, "production");
  assert.equal(
    buildInfo({ ANYDIVE_INTERNAL_BUILD: "true" }).channel,
    "production",
  );
  assert.equal(buildInfo({ ANYDIVE_INTERNAL_BUILD: "1" }).channel, "internal");
  assert.equal(
    normalizeBuild({ channel: "internal", upload: true, receiver: "private" })
      .upload,
    false,
  );
  const d = fixture(t, { build: buildInfo({}) });
  d.record("start");
  assert.equal(d.info().enabled, false);
  assert.equal(fs.existsSync(d.directory), false);
  assert.throws(() => d.bundle(), /unavailable/);
});

test("local internal packages record the checkout SHA when CI metadata is absent", () => {
  const sha = "b".repeat(40),
    ci = "c".repeat(40);
  assert.equal(
    buildInfo({ ANYDIVE_INTERNAL_BUILD: "1" }, () => sha).revision,
    sha,
  );
  assert.equal(
    buildInfo({ GITHUB_SHA: ci }, () => {
      throw Error("must not query git");
    }).revision,
    ci,
  );
  assert.equal(buildInfo({}, () => "PRIVATE_PATH").revision, "");
  assert.equal(buildInfo({}, () => "").revision, "");
});

test("unwritable log location does not crash the application", (t) => {
  const d = fixture(t);
  fs.rmSync(d.directory, { recursive: true });
  fs.writeFileSync(d.directory, "occupied");
  assert.doesNotThrow(() => d.record("start"));
  assert.equal(d.info().available, false);
  assert.throws(() => d.bundle(), /unavailable/);
});

test("error locations help debugging without exposing stack messages or user directories", () => {
  assert.deepEqual(
    errorFields({
      name: "TypeError",
      stack:
        "TypeError: private speech\n at run (/Users/private/AnyDive/app/setup.js:412:9)",
    }),
    { errorKind: "TypeError", file: "setup.js", line: 412, column: 9 },
  );
  assert.deepEqual(
    errorFields({
      name: "secret-key",
      stack: "private\n at run (/Users/private/app/secret.js:2:1)",
    }),
    { line: 2, column: 1 },
  );
});

test("task diagnostics distinguish preview, dispatch and HTTP failure without recording content", (t) => {
  const d = fixture(t);
  d.record("task", {
    provider: "deepseek",
    model: "deepseek-flash",
    stage: "action",
    state: "preview",
    preview: true,
    visual: false,
    count: 1,
    text: "private transcript",
  });
  d.record("action", {
    action: "open_url",
    state: "started",
    url: "https://private.example/secret",
  });
  d.record("error", {
    stage: "model",
    ...errorFields(Error("DeepSeek HTTP 401 secret-token")),
  });
  const report = unpack(d);
  assert.equal(report.records[0].state, "preview");
  assert.equal(report.records[0].preview, true);
  assert.equal(report.records[0].model, "deepseek-flash");
  assert.equal(report.records[1].action, "open_url");
  assert.equal(report.records[2].httpStatus, 401);
  assert.equal(report.records[2].reason, "http");
  assert.doesNotMatch(JSON.stringify(report), /private|secret/);
  assert.equal(errorFields({ cause: { code: "ENOTFOUND" } }).reason, "network");
  assert.equal(
    errorFields(
      "Could not reach api.openai.com. Check your network, VPN or proxy. (UND_ERR_PRX_CONN)",
    ).networkCode,
    "UND_ERR_PRX_CONN",
  );
  assert.equal(errorFields({ name: "TimeoutError" }).reason, "timeout");
});

test("caption, system audio and speaker-bleed diagnostics never carry subtitle text", (t) => {
  const d = fixture(t);
  d.record("caption", {
    stage: "captions",
    state: "started",
    text: "private subtitle",
  });
  d.record("caption", {
    stage: "captions",
    state: "completed",
    translation: "private translation",
    translateMs: 1450,
    firstTokenMs: 620,
    scanCount: 4,
    sameCount: 2,
    noneCount: 1,
    captionCount: 1,
    partialCount: 2,
    gatedSkips: 3,
    translateFailed: 0,
    captionChars: 15,
  });
  d.record("caption", {
    stage: "captions",
    state: "ended",
  });
  d.record("system-audio", { stage: "system-audio", state: "started" });
  d.record("voice-bleed", {
    stage: "voice",
    source: "macos",
    state: "skipped",
    transcript: "private words",
  });
  d.record("task", { stage: "model", state: "completed", replyKind: "result" });
  const report = unpack(d);
  assert.deepEqual(
    report.records.map((record) => [record.event, record.state]),
    [
      ["caption", "started"],
      ["caption", "completed"],
      ["caption", "ended"],
      ["system-audio", "started"],
      ["voice-bleed", "skipped"],
      ["task", "completed"],
    ],
  );
  assert.equal(report.records[4].source, "macos");
  assert.equal(report.records[5].replyKind, "result");
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.equal(report.records[1].translateMs, 1450);
  assert.equal(report.records[1].firstTokenMs, 620);
  assert.equal(report.records[1].scanCount, 4);
  assert.equal(report.records[1].sameCount, 2);
  assert.equal(report.records[1].captionCount, 1);
  assert.equal(report.records[1].gatedSkips, 3);
  assert.equal(report.records[1].captionChars, 15);
  // Uploaded copies are rebuilt through the same allowlist.
  const uploaded = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.deepEqual(uploaded.records, report.records);
});

test("planner rounds carry sanitized commands, grounding and a screen thumbnail", (t) => {
  const d = fixture(t);
  d.record("voice-final", {
    stage: "voice",
    source: "macos",
    state: "completed",
    text: "给这条点赞",
  });
  d.record("planner", {
    stage: "model",
    state: "executed",
    frame: 3,
    modelName: "deepseek-chat",
    completed: 1,
    requested: 1,
    changed: false,
    commands: "click 500,300",
    detail: "给这条点赞",
    timing: {
      capture: 40,
      network: 600,
      firstToken: 300,
      total: 900,
      tokens: 512,
      cached: 256,
    },
    grounding: {
      source: "consensus",
      x: 512,
      y: 305,
      confidence: 0.9,
      votes: 3,
      cropCount: 4,
      original: { x: 500, y: 300 },
      crops: [
        { crop: 1, state: "point", x: 510, y: 300, confidence: 0.8 },
        { crop: 2, state: "none" },
      ],
      detail: "private detail",
    },
    view: {
      display: 1,
      cursor: [10, 20],
      frameTime: 100,
      imageWidth: 1440,
      imageHeight: 900,
      images: 2,
    },
    url: "https://private.example",
  });
  d.frame({
    frame: 3,
    image:
      "data:image/jpeg;base64," + Buffer.from("fake-jpeg").toString("base64"),
  });
  const report = unpack(d);
  assert.equal(report.records[0].text, "给这条点赞");
  const planner = report.records[1];
  assert.equal(planner.commands, "click 500,300");
  assert.equal(planner.detail, "给这条点赞");
  assert.equal(planner.changed, false);
  assert.deepEqual(planner.timing, {
    capture: 40,
    network: 600,
    firstToken: 300,
    total: 900,
    tokens: 512,
    cached: 256,
  });
  assert.equal(planner.grounding.source, "consensus");
  assert.deepEqual(planner.grounding.original, { x: 500, y: 300 });
  assert.equal(planner.grounding.confidence, 0.9);
  assert.equal(planner.grounding.crops.length, 2);
  assert.equal(planner.grounding.crops[0].confidence, 0.8);
  assert.deepEqual(planner.view.cursor, [10, 20]);
  assert.equal(planner.url, undefined);
  assert.equal(planner.grounding.detail, undefined);
  assert.equal(report.frames.length, 1);
  assert.equal(report.frames[0].frame, 3);
  const uploaded = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.deepEqual(uploaded.frames, report.frames);
  assert.deepEqual(uploaded.records, report.records);
});

test("call, gesture and artwork diagnostics survive uploads without private names", (t) => {
  const d = fixture(t);
  d.record("call", {
    state: "started",
    stage: "call",
    transcript: "private conversation",
  });
  d.record("call", { state: "assist-on", stage: "call" });
  d.record("call", { state: "camera-on", stage: "call" });
  d.record("task", {
    state: "started",
    call: true,
    camera: true,
    assist: true,
  });
  d.record("gesture", {
    state: "answered",
    gesture: "one",
    confidence: 0.9123,
    options: 2,
    hand: "private hand details",
  });
  d.record("art", {
    action: "draw",
    shape: "text",
    text: "张伟",
    textLength: 2,
    surface: "call",
    call: true,
  });
  d.record("art", {
    action: "clear",
    shape: "",
    surface: "auto",
    call: false,
  });
  const report = unpack(d);
  assert.deepEqual(
    report.records.map(({ event, state, action }) => [event, state, action]),
    [
      ["call", "started", undefined],
      ["call", "assist-on", undefined],
      ["call", "camera-on", undefined],
      ["task", "started", undefined],
      ["gesture", "answered", undefined],
      ["art", undefined, "draw"],
      ["art", undefined, "clear"],
    ],
  );
  assert.equal(report.records[0].stage, "call");
  assert.equal(report.records[3].call, true);
  assert.equal(report.records[3].camera, true);
  assert.equal(report.records[3].assist, true);
  assert.equal(report.records[4].gesture, "one");
  assert.equal(report.records[4].confidence, 0.912);
  assert.equal(report.records[4].options, 2);
  assert.equal(report.records[5].shape, "text");
  assert.equal(report.records[5].textLength, 2);
  assert.equal(report.records[5].surface, "call");
  assert.equal(report.records[5].call, true);
  assert.equal(report.records[6].call, false);
  assert.doesNotMatch(JSON.stringify(report), /private|张伟/);
  const uploaded = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.deepEqual(uploaded.records, report.records);
});

test("diagnostics distinguish transcription, admission and effective action routing without profiles", (t) => {
  const d = fixture(t);
  d.record("voice-transcript", { text: "往下挪一点", state: "completed" });
  d.record("voice-admission", {
    role: "guest",
    state: "rejected",
    reason: "mismatch",
    owner: false,
    score: 0.2,
    seconds: 1.4,
    embedding: [1, 2],
  });
  d.record("task-route", {
    role: "owner",
    operation: "new",
    actionEnabled: true,
    routeReason: "action",
    speaker: "PRIVATE NAME",
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records[0].text, "往下挪一点");
  assert.equal(report.records[1].owner, false);
  assert.equal(report.records[1].seconds, 1.4);
  assert.equal(report.records[2].actionEnabled, true);
  assert.equal(report.records[2].routeReason, "action");
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|embedding/);
});

test("system audio native stage/code and recognition progress survive sanitization without raw text", (t) => {
  const d = fixture(t);
  d.record("system-audio", {
    stage: "system-audio",
    state: "failed",
    source: "system-audio",
    nativeStage: 3,
    nativeCode: -3801,
    nativeCalls: 12,
    nativeSamples: 24000,
    text: "private media speech",
    message: "private path",
  });
  d.record("system-audio", {
    stage: "recognizer",
    state: "completed",
    source: "system-audio",
    captionChars: 16,
    text: "private media speech",
  });
  const report = unpack(d);
  assert.equal(report.records[0].nativeCode, -3801);
  assert.equal(report.records[0].nativeStage, 3);
  assert.equal(report.records[0].source, "system-audio");
  assert.equal(report.records[1].captionChars, 16);
  assert.doesNotMatch(JSON.stringify(report), /private/);
});

test("blank system receipts retain bounded lifecycle counters through export, never passive content", (t) => {
  const d = fixture(t);
  d.record("system-audio", {
    stage: "recognizer",
    source: "system-audio",
    state: "skipped",
    reason: "no-transcript",
    captionChars: 0,
    sampleRate: 24000,
    audioFrames: 700,
    vadFrames: 437,
    emptyCount: 59,
    emptySegments: 1,
    speechPhase: "idle",
    durationMs: 12000,
    text: "private media",
    pcm: [1, 2, 3],
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  const row = report.records[0];
  assert.equal(row.reason, "no-transcript");
  assert.equal(row.emptyCount, 59);
  assert.equal(row.emptySegments, 1);
  assert.equal(row.sampleRate, 24000);
  assert.equal(row.audioFrames, 700);
  assert.equal(row.vadFrames, 437);
  assert.equal(row.speechPhase, "idle");
  assert.doesNotMatch(JSON.stringify(report), /private|pcm/);
});

test("unknown identity cannot be logged as an owner; gate reason and identity reason stay separate", (t) => {
  const d = fixture(t);
  d.record("voice-admission", {
    known: false,
    owner: true,
    reason: "identity-pending",
    identityReason: "budget",
    embedding: [1, 2],
    name: "PRIVATE NAME",
  });
  d.record("voice-admission", {
    known: true,
    owner: true,
    reason: "owner-over-media",
    identityReason: "matched",
    media: { speaking: true, flowing: false },
  });
  d.record("voice-admission", { identityReason: "PRIVATE TOKEN" });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.equal(report.records[0].owner, undefined);
  assert.equal(report.records[0].known, false);
  assert.equal(report.records[0].reason, "identity-pending");
  assert.equal(report.records[0].identityReason, "budget");
  assert.equal(report.records[1].reason, "owner-over-media");
  assert.equal(report.records[1].identityReason, "matched");
  assert.equal(report.records[1].owner, true);
  assert.equal(report.records[1].media.flowing, false);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|embedding/);
});

test("local speech and recording lifecycle retain safe causes, never private paths", (t) => {
  const d = fixture(t);
  d.record("local-speech", {
    state: "failed",
    ...errorFields(
      Object.assign(Error("PRIVATE_PATH"), {
        code: "LOCAL_SPEECH_PYTHON_MISSING",
        spawnCode: "ENOENT",
        localSpeechMode: "asr",
        exitCode: 2,
      }),
    ),
  });
  d.record("case-recording", {
    recordingState: "saved",
    recording: false,
    file: "PRIVATE_VIDEO_PATH",
  });
  d.record("quit-request", {
    state: "started",
    quitSource: "toolbar",
    recording: true,
  });
  d.record("ui", {
    state: "collapsed",
    immersive: true,
    visible: true,
    recording: true,
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].localSpeechCode, "LOCAL_SPEECH_PYTHON_MISSING");
  assert.equal(rows[0].spawnCode, "ENOENT");
  assert.equal(rows[0].localSpeechMode, "asr");
  assert.equal(rows[1].recordingState, "saved");
  assert.equal(rows[2].quitSource, "toolbar");
  assert.equal(rows[3].immersive, true);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
  const unknown = errorFields({
    code: "LOCAL_SPEECH_PRIVATE_PATH",
    spawnCode: "PRIVATE_PATH",
    processSignal: "PRIVATE",
  });
  assert.doesNotMatch(JSON.stringify(unknown), /PRIVATE/);
});

test("recording lifecycle reports retain state but never video paths", (t) => {
  const d = fixture(t);
  d.record("case-recording", {
    recordingState: "saved",
    recording: false,
    file: "PRIVATE_VIDEO_PATH",
  });
  d.record("quit-request", {
    state: "started",
    quitSource: "toolbar",
    recording: true,
  });
  d.record("ui", {
    state: "collapsed",
    immersive: true,
    visible: true,
    recording: true,
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].recordingState, "saved");
  assert.equal(rows[1].quitSource, "toolbar");
  assert.equal(rows[2].immersive, true);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test("Harness work and effect diagnostics retain causal IDs without text, app titles or raw scope", () => {
  const { fields } = require("../app/diagnostics");
  const row = fields(
    {
      workId: 8,
      goalId: 3,
      goalRevision: 2,
      effectId: 9,
      frame: 5,
      scopeKind: "desktop",
      workKind: "planner",
      authority: "control",
      effectState: "unknown",
      effectAction: "type",
      operation: "cancelled",
      durationMs: 42,
      app: "Private inbox",
      text: "secret",
      scope: "call:private-name",
      fingerprint: "abc",
    },
    "effect",
  );
  assert.equal(row.effectId, 9);
  assert.equal(row.effectState, "unknown");
  assert.equal(row.goalRevision, 2);
  assert.equal(row.workKind, "planner");
  assert(!JSON.stringify(row).includes("Private"));
  assert(!JSON.stringify(row).includes("private-name"));
  assert(!JSON.stringify(row).includes("secret"));
  assert(!JSON.stringify(row).includes("abc"));
});

test("main-process monotonic timestamps survive export and cannot be injected by payload", (t) => {
  const d = fixture(t);
  d.record("interaction", {
    interactionId: 8,
    interactionSource: "text",
    state: "started",
    monotonicMs: 999999999999,
    wallTimeMs: 1,
    clockSession: "00000000-0000-0000-0000-000000000000",
    recordSequence: 900000,
  });
  d.record("voice-playback", {
    interactionId: 8,
    state: "playing",
    relatedInteractionIds: [9, "PRIVATE"],
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert(
    report.records.every(
      (r) =>
        Number.isSafeInteger(r.monotonicMs) &&
        r.monotonicMs >= 0 &&
        r.monotonicMs < 999999999999,
    ),
  );
  assert(report.records[1].monotonicMs >= report.records[0].monotonicMs);
  for (const [i, row] of report.records.entries()) {
    assert.match(row.time, /\.\d{3}Z$/);
    assert.equal(row.wallTimeMs, Date.parse(row.time));
    assert.equal(row.clockSession, require("../app/system-clock").clockSession);
    assert.equal(row.recordSequence, i + 1);
  }
  assert.deepEqual(report.records[1].relatedInteractionIds, [9]);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});

test("viewport freshness outcomes and reservation receipts survive upload without raw visual evidence", (t) => {
  const d = fixture(t);
  d.record("viewport-feedback", {
    state: "unverified",
    stage: "action",
    reason: "viewport-context-changed",
    frame: 401,
    durationMs: 31,
    plannerPreempted: true,
    evidence: "PRIVATE screen text",
  });
  d.record("task", {
    state: "paused",
    reason: "task-token-budget",
    tokenSpent: 300000,
    tokenLimit: 250000,
    tokenReserve: 24000,
    completedCount: 1,
    plannerRounds: 2,
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].event, "viewport-feedback");
  assert.equal(rows[0].reason, "viewport-context-changed");
  assert.equal(rows[0].state, "unverified");
  assert.equal(rows[0].plannerPreempted, true);
  assert.equal(rows[1].tokenReserve, 24000);
  assert.equal(rows[1].completedCount, 1);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test("task contracts, fresh evidence and ledger completion remain separate after upload sanitization", (t) => {
  const d = fixture(t);
  for (const taskPhase of ["intent", "evidence", "completed", "blocked"])
    d.record("task-feedback", {
      taskPhase,
      scopeKind: "desktop",
      goalId: 6,
      goalRevision: 2,
      frame: 14,
      taskKind: "scroll",
      scrollDirection: "down",
      scrollAmount: "one",
      objective: "PRIVATE_GOAL",
      evidence: "PRIVATE_PAGE",
      contact: "PRIVATE_PERSON",
    });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.deepEqual(
    rows.map((row) => row.taskPhase),
    ["intent", "evidence", "completed", "blocked"],
  );
  for (const row of rows) {
    assert.equal(row.goalId, 6);
    assert.equal(row.goalRevision, 2);
    assert.equal(row.frame, 14);
    assert.equal(row.taskKind, "scroll");
    assert.equal(row.scrollDirection, "down");
    assert.equal(row.scrollAmount, "one");
  }
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test("microcycle phases retain goal/step/frame correlation after both sanitizer passes without raw content", (t) => {
  const d = fixture(t);
  const phases = [
    "prepared",
    "dispatched",
    "reviewing",
    "planning",
    "verified",
    "released",
    "not-achieved",
    "uncertain",
    "discarded",
    "blocked",
    "retired",
  ];
  for (const stepPhase of phases)
    d.record("step-feedback", {
      stepPhase,
      stepId: 3,
      goalId: 6,
      goalRevision: 2,
      scopeKind: "desktop",
      dispatchedFrame: 10,
      observedFrame: 11,
      dispatchFence: 20,
      captureFence: 21,
      reason: "step-verified",
      state: "completed",
      durationMs: 80,
      reviewDurationMs: 35,
      expectation: "PRIVATE_TARGET",
      evidence: "PRIVATE_SCREEN",
      actions: "PRIVATE_TEXT",
    });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.deepEqual(
    rows.map((r) => r.stepPhase),
    phases,
  );
  for (const row of rows) {
    assert.equal(row.stepId, 3);
    assert.equal(row.goalId, 6);
    assert.equal(row.goalRevision, 2);
    assert.equal(row.dispatchedFrame, 10);
    assert.equal(row.observedFrame, 11);
    assert.equal(row.dispatchFence, 20);
    assert.equal(row.captureFence, 21);
    assert.equal(row.reviewDurationMs, 35);
  }
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test("internal pause and missing capture boundary retain precise reasons without private wording", (t) => {
  const d = fixture(t);
  d.record("task", { state: "paused", replyKind: "status", text: "PRIVATE" });
  d.record("voice-playback", {
    state: "skipped",
    reason: "internal-status",
    text: "PRIVATE",
  });
  d.record("step-feedback", {
    state: "paused",
    reason: "step-missing-boundary",
    stepId: 1,
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].state, "paused");
  assert.equal(rows[0].replyKind, "status");
  assert.equal(rows[1].reason, "internal-status");
  assert.equal(rows[2].reason, "step-missing-boundary");
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test("audio route and enrollment lifecycle export retains state but not device or biometric data", (t) => {
  const d = fixture(t);
  d.record("voice-route", {
    audioRouteEvent: "devices-changed",
    inputReadyState: "live",
    audioContextState: "running",
    inputChanged: true,
    outputChanged: true,
    inputMatchesDefault: false,
    trackMuted: false,
    trackEnabled: true,
    systemAudioRunning: true,
    echoControlled: true,
    noiseSuppressed: true,
    sampleRate: 24000,
    channelCount: 1,
    audioFrames: 42,
    deviceId: "PRIVATE_DEVICE",
    groupId: "PRIVATE_GROUP",
    label: "PRIVATE_NAME",
  });
  d.record("voiceprint-enrollment", {
    state: "saved",
    durationMs: 100,
    embedding: [1, 2],
    samples: [1, 2],
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].inputMatchesDefault, false);
  assert.equal(rows[0].systemAudioRunning, true);
  assert.equal(rows[0].sampleRate, 24000);
  assert.equal(rows[0].audioFrames, 42);
  assert.equal(rows[0].audioRouteEvent, "devices-changed");
  assert.equal(rows[1].event, "voiceprint-enrollment");
  assert.equal(rows[1].state, "saved");
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|embedding|samples/);
});

test("camera event freshness and PCM failure structure survive private export without frames or audio", (t) => {
  const d = fixture(t);
  d.record("scene-watch", {
    state: "cancelled",
    reason: "scene-newer-frame",
    frame: 17,
    evidenceAgeMs: 1200,
    imageCount: 2,
    samples: "PRIVATE",
  });
  d.record("voice-playback", {
    state: "failed",
    audioFailure: "block-sequence",
    audioContextState: "running",
    chunk: 8,
    expectedChunk: 7,
    sampleRate: 16000,
    sampleCount: 1600,
    pendingBlocks: 3,
    samples: "PRIVATE",
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].reason, "scene-newer-frame");
  assert.equal(rows[0].evidenceAgeMs, 1200);
  assert.equal(rows[1].audioFailure, "block-sequence");
  assert.equal(rows[1].expectedChunk, 7);
  assert(!JSON.stringify(rows).includes("PRIVATE"));
  const detail = require("../app/diagnostics").errorFields(
    Object.assign(Error("Speech playback failed."), rows[1]),
  );
  assert.equal(detail.audioFailure, "block-sequence");
  assert.equal(detail.sampleCount, 1600);
});

test("schedule routing and handoff reasons survive both sanitizers without task content", (t) => {
  const d = fixture(t);
  d.record("task-route", {
    operation: "queue",
    routeReason: "action",
    task: "private request",
  });
  d.record("goal", {
    operation: "handoff",
    status: "paused",
    reason: "schedule-review",
    goalId: 42,
    revision: 3,
    objective: "private objective",
  });
  const rows = unpack(d).records;
  const route = rows.find((r) => r.event === "task-route");
  const goal = rows.find((r) => r.event === "goal");
  assert.equal(route.operation, "queue");
  assert.equal(goal.reason, "schedule-review");
  assert.equal(goal.goalId, 42);
  assert.equal(goal.goalRevision, 3);
  assert.doesNotMatch(
    JSON.stringify(rows),
    /private request|private objective/,
  );
});

test("whole-task disposition and waiting-evidence survive upload without raw obligations", (t) => {
  const d = fixture(t);
  d.record("task-feedback", {
    taskPhase: "review",
    reviewOutcome: "partial",
    contractVersion: 4,
    progressVersion: 2,
    outputVersion: 3,
    remainingCount: 1,
    obligations: [{ evidence: "PRIVATE article content" }],
    remaining: ["PRIVATE name"],
  });
  d.record("task-feedback", {
    taskPhase: "evidence-wait",
    evidenceWaitState: "waiting",
  });
  d.record("step-feedback", {
    stepPhase: "waiting",
    state: "waiting-evidence",
    reason: "step-review-unavailable",
  });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows[0].taskPhase, "review");
  assert.equal(rows[0].reviewOutcome, "partial");
  assert.equal(rows[0].progressVersion, 2);
  assert.equal(rows[0].remainingCount, 1);
  assert.equal(rows[1].taskPhase, "evidence-wait");
  assert.equal(rows[1].evidenceWaitState, "waiting");
  assert.equal(rows[2].state, "waiting-evidence");
  assert.equal(rows[2].reason, "step-review-unavailable");
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test("recovery scheduling and dependent-input reasons survive sanitized diagnostics", (t) => {
  const d = fixture(t);
  const reasons = [
    "recovery-current-state",
    "recovery-wait-expired",
    "capture-context-unstable",
    "capture-timeout",
    "recovery-fallback-ready",
    "step-plan-context-changed",
    "recovery-no-new-route",
    "dependent-input-unverified",
  ];
  for (const reason of reasons) {
    d.record("task-feedback", {
      loopLane: "execution",
      loopState: "fallback-decision",
      reason,
      goalId: 1,
      goalRevision: 2,
      evidence: "PRIVATE screenshot text",
    });
  }
  const rows = unpack(d).records.filter((row) => row.event === "task-feedback");
  assert.deepEqual(
    rows.map((row) => row.reason),
    reasons,
  );
  assert(
    rows.every((row) => row.reason && row.loopState === "fallback-decision"),
  );
  assert(!JSON.stringify(rows).includes("PRIVATE"));
});

test("planning admissions export a bounded reason, millisecond time and hashed obligation, never private labels", (t) => {
  const d = fixture(t);
  for (const reason of [
    "bounded-correction",
    "bounded-alternative-decision",
    "distinct-advisory-route",
    "repaired-matching-prerequisite",
    "alternate-interface",
  ])
    d.record("task-feedback", {
      loopLane: "execution",
      loopState: "admitted",
      reason,
      admittedAt: 234567,
      recoveryRounds: 2,
      obligationKey: "a".repeat(24),
      obligationId: "PRIVATE recipient",
      key: "PRIVATE app",
    });
  for (const loopState of [
    "scene-updated",
    "preparation-verified",
    "prerequisite-resolved",
    "protocol-normalized",
    "protocol-accepted",
  ])
    d.record("task-feedback", {
      loopState,
      obligationKey: "PRIVATE text",
      evidence: "PRIVATE screen",
    });
  const rows = JSON.parse(gunzipSync(sanitizeBundle(d.bundle()))).records;
  assert.equal(rows.length, 10);
  for (const row of rows.slice(0, 5)) {
    assert.equal(row.loopState, "admitted");
    assert(row.reason);
    assert.equal(row.admittedAt, 234567);
    assert.equal(row.recoveryRounds, 2);
    assert.equal(row.obligationKey, "a".repeat(24));
  }
  assert(rows.slice(5).every((row) => row.loopState && !row.obligationKey));
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});
