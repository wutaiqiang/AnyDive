const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { gzipSync, gunzipSync } = require("node:zlib");
const { randomBytes } = require("node:crypto");
const { createDiagnostics, sanitizeBundle } = require("../app/diagnostics");
const {
  DiagnosticUploader,
  digest,
  blobSha,
  maxReports,
  maxReportBytes,
} = require("../app/diagnostics-upload");
const {
  DiagnosticFailure,
  helperEnvironment,
  helperProxyEnvironment,
  loginFailure,
  deviceCode,
  apiResponse,
  createGitHubClient,
} = require("../app/diagnostics-github");
const { normalizeBuild } = require("../app/build-info");
const { buildInfo } = require("../scripts/build-info");

const build = normalizeBuild({
  channel: "internal",
  upload: true,
  uploadRepository: "example/private-logs",
  uploadRepositoryId: 123,
});
function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-upload-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let clock = Date.now();
  const files = new Map(),
    calls = [],
    timers = new Set(),
    codes = [];
  const repository = {
    id: 123,
    full_name: "example/private-logs",
    private: true,
    permissions: { push: true },
  };
  const control = {
    online: true,
    authenticated: true,
    lostResponse: false,
    forgot: 0,
    hook: null,
  };
  const client = {
    ready: () => control.authenticated,
    forget: () => {
      control.forgot++;
      control.authenticated = false;
    },
    async login({ onCode }) {
      onCode("ABCD-1234");
      control.authenticated = true;
    },
    async request(method, endpoint, body, signal) {
      calls.push({ method, endpoint, body });
      if (control.hook) await control.hook(method, endpoint, signal);
      if (signal?.aborted) throw new DiagnosticFailure("cancelled");
      if (!control.authenticated) throw new DiagnosticFailure("auth-required");
      if (!control.online) throw new DiagnosticFailure("network");
      if (endpoint === "repos/example/private-logs")
        return { status: 200, data: repository };
      const key = endpoint.replace("?ref=main", "");
      if (method === "GET")
        return files.has(key)
          ? { status: 200, data: { sha: blobSha(files.get(key)) } }
          : { status: 404 };
      const buffer = Buffer.from(body.content, "base64");
      files.set(key, buffer);
      if (control.lostResponse) {
        control.lostResponse = false;
        throw new DiagnosticFailure("network");
      }
      return { status: 201, data: { content: { sha: blobSha(buffer) } } };
    },
  };
  const diagnostics = createDiagnostics({
    directory: path.join(directory, "logs"),
    build,
    version: "0.1.0",
  });
  diagnostics.record("start");
  const args = {
    directory: path.join(directory, "upload"),
    build,
    diagnostics,
    client,
    now: () => clock,
    onCode: (code) => codes.push(code),
    setTimer: (fn, ms) => {
      const timer = { fn, ms };
      timers.add(timer);
      return timer;
    },
    clearTimer: (timer) => timers.delete(timer),
    ...options,
  };
  let uploader = new DiagnosticUploader(args);
  t.after(() => uploader.dispose());
  return {
    get uploader() {
      return uploader;
    },
    directory,
    args,
    diagnostics,
    client,
    files,
    calls,
    repository,
    control,
    timers,
    codes,
    advance(ms = 60001) {
      clock += ms;
    },
    async connect() {
      uploader.connect();
      await uploader.auth;
    },
    restart() {
      uploader.dispose();
      uploader = new DiagnosticUploader(args);
      return uploader;
    },
    writes: () => calls.filter((c) => c.method === "PUT"),
  };
}

test("production and incomplete destinations cannot create upload storage or use the network", async (t) => {
  const f = fixture(t, {
    build: normalizeBuild({ ...build, channel: "production" }),
  });
  assert.equal(f.uploader.enabled, false);
  await f.connect();
  await f.uploader.flush();
  assert.equal(f.calls.length, 0);
  assert.equal(fs.existsSync(f.args.directory), false);
  for (const changes of [
    { uploadRepositoryId: 0 },
    { uploadRepository: "../secrets" },
    { upload: false },
  ])
    assert.equal(normalizeBuild({ ...build, ...changes }).upload, false);
  assert.equal(
    buildInfo({
      ANYDIVE_DIAGNOSTICS_UPLOAD: "1",
      ANYDIVE_DIAGNOSTICS_REPOSITORY: "example/private-logs",
      ANYDIVE_DIAGNOSTICS_REPOSITORY_ID: "123",
    }).upload,
    false,
  );
  assert.equal(
    buildInfo({
      ANYDIVE_INTERNAL_BUILD: "1",
      ANYDIVE_DIAGNOSTICS_UPLOAD: "1",
      ANYDIVE_DIAGNOSTICS_REPOSITORY: "example/private-logs",
      ANYDIVE_DIAGNOSTICS_REPOSITORY_ID: "123",
    }).upload,
    true,
  );
});

test("local ASR stage records reach the existing consented PRIVATE repository upload, sanitized twice", async (t) => {
  const f = fixture(t);
  f.diagnostics.record("local-asr", {
    source: "qwen3-asr",
    interactionId: 71,
    asr: {
      workerId: 2,
      generation: 1,
      segmentId: 7,
      lane: "microphone",
      phase: "finish",
      state: "started",
      queueMs: 500,
      endWaitMs: 8000,
      pcm: "PRIVATE-PCM",
      text: "PRIVATE-WORDS",
      path: "/PRIVATE-PATH",
    },
  });
  assert.equal(f.writes().length, 0);
  await f.connect();
  await f.uploader.flush();
  assert.equal(f.writes().length, 1);
  const report = JSON.parse(gunzipSync([...f.files.values()][0]));
  const row = report.records.find((r) => r.event === "local-asr");
  assert.equal(row.interactionId, 71);
  assert.equal(row.asr.phase, "finish");
  assert.equal(row.asr.endWaitMs, 8000);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE-/);
  assert(
    f.calls.some(
      (c) => c.method === "GET" && c.endpoint === "repos/example/private-logs",
    ),
  );
});

test("ASR metadata gets a bounded one-minute upload cadence only after consent", async (t) => {
  const f = fixture(t);
  f.uploader.changed("local-asr");
  assert.equal(f.timers.size, 0);
  await f.connect();
  await f.uploader.flush();
  f.timers.clear();
  f.uploader.timer = undefined;
  f.advance();
  f.uploader.changed("local-asr");
  assert([...f.timers].some((timer) => timer.ms === 60000));
  const size = f.timers.size;
  for (let i = 0; i < 100; i++) f.uploader.changed("local-asr");
  assert.equal(
    f.timers.size,
    size,
    "stage bursts do not create network jobs per chunk",
  );
  await f.uploader.pause(true);
  f.timers.clear();
  f.uploader.changed("local-asr");
  assert.equal(f.timers.size, 0);
});

test("uploads require explicit connection, contain sanitized reports, and skip unchanged snapshots", async (t) => {
  const f = fixture(t);
  f.diagnostics.record("apple-error", {
    key: "private-key",
    text: "private-speech",
    details: [
      {
        domain: "kAFAssistantErrorDomain",
        code: 1101,
        message: "private-message",
      },
    ],
  });
  await f.uploader.flush();
  assert.equal(f.calls.length, 0);
  assert.equal(f.uploader.status().pending, 0);
  await f.connect();
  assert.deepEqual(f.codes, ["ABCD-1234"]);
  assert.equal(f.uploader.status().code, "");
  await f.uploader.flush();
  assert.equal(f.writes().length, 1);
  const text = gunzipSync([...f.files.values()][0]).toString();
  for (const secret of [
    "private-key",
    "private-speech",
    "private-message",
    "ABCD-1234",
    f.directory,
  ])
    assert.equal(text.includes(secret), false);
  assert.deepEqual(JSON.parse(text).records[1].details, [
    { domain: "kAFAssistantErrorDomain", code: 1101 },
  ]);
  assert.equal(f.uploader.status().pending, 0);
  assert.ok(f.uploader.status().lastUpload > 0);
  f.advance();
  f.uploader.changed("settings");
  await f.uploader.flush();
  assert.equal(f.writes().length, 1);
});

test("call debug events are queued quickly and uploaded in the background", async (t) => {
  const f = fixture(t);
  await f.connect();
  await f.uploader.flush();
  const initialWrites = f.writes().length;
  f.diagnostics.record("call", { state: "started", stage: "call" });
  f.uploader.changed("call");
  assert.ok([...f.timers].some((timer) => timer.ms > 0 && timer.ms <= 60000));
  f.advance(61000);
  await f.uploader.flush();
  assert.equal(f.writes().length, initialWrites + 1);
  const report = JSON.parse(
    gunzipSync([...f.files.values()].at(-1)).toString(),
  );
  assert.ok(
    report.records.some(
      (record) =>
        record.event === "call" &&
        record.state === "started" &&
        record.stage === "call",
    ),
  );
});

test("privacy, immutable repository identity, and write access are checked before every write", async (t) => {
  for (const change of [
    { private: false },
    { id: 456 },
    { full_name: "other/private-logs" },
    { permissions: { push: false } },
    { archived: true },
  ]) {
    const f = fixture(t);
    await f.connect();
    Object.assign(f.repository, change);
    await f.uploader.flush();
    assert.equal(f.writes().length, 0);
    assert.equal(
      f.calls.filter((c) => c.endpoint.includes("/contents/")).length,
      0,
    );
    assert.ok(
      ["private-required", "access-denied"].includes(
        f.uploader.status().problem,
      ),
    );
  }
});

test("offline reports survive restarts, back off, and resume without another authorization", async (t) => {
  const f = fixture(t);
  await f.connect();
  f.control.online = false;
  await f.uploader.flush();
  assert.equal(f.uploader.status().pending, 1);
  const count = f.calls.length;
  await f.uploader.flush();
  assert.equal(f.calls.length, count);
  f.restart();
  assert.equal(f.uploader.status().connected, true);
  assert.equal(f.uploader.status().pending, 1);
  f.control.online = true;
  f.advance();
  await f.uploader.flush();
  assert.equal(f.writes().length, 1);
  assert.equal(f.uploader.status().pending, 0);
  assert.equal(f.codes.length, 1);
});

test("manual upload snapshots current logs ahead of old reports without resuming automatic uploads", async (t) => {
  const f = fixture(t);
  await f.connect();
  await f.uploader.flush();
  await f.uploader.pause(true);
  f.diagnostics.record("task", { state: "paused", durationMs: 101 });
  f.uploader.dirty = true;
  const old = f.uploader.enqueue();
  assert.equal(f.uploader.queue[0].name, old);
  f.diagnostics.record("task", { state: "paused", durationMs: 107 });
  // No advance: manual upload bypasses the ordinary one-minute cadence.
  const result = await f.uploader.uploadNow();
  assert.equal(result.manualState, "succeeded");
  assert.equal(result.paused, true);
  assert.equal(result.phase, "paused");
  assert.equal(result.pending, 1);
  assert.equal(f.uploader.queue[0].name, old);
  const report = JSON.parse(gunzipSync([...f.files.values()].at(-1)));
  assert(report.records.some((row) => row.durationMs === 107));
  assert(result.lastReportTime >= Date.parse(report.records.at(-1).time));
  const writes = f.writes().length;
  await f.uploader.uploadNow();
  assert.equal(
    f.writes().length,
    writes,
    "unchanged latest logs do not upload old backlog instead",
  );
  assert.equal(f.uploader.status().pending, 1);
  f.restart();
  assert.equal(f.uploader.status().lastReportTime, result.lastReportTime);
  assert.equal(f.uploader.status().paused, true);
});

test("manual retry does not claim success offline and does not wait for automatic backoff", async (t) => {
  const f = fixture(t);
  await f.connect();
  f.control.online = false;
  assert.equal((await f.uploader.uploadNow()).manualState, "failed");
  assert.equal(f.uploader.status().problem, "network");
  assert.equal(f.uploader.status().lastReportTime, 0);
  assert.equal(f.uploader.status().pending, 1);
  f.control.online = true;
  assert.equal((await f.uploader.uploadNow()).manualState, "succeeded");
  assert.equal(f.writes().length, 1);
  assert.equal(f.uploader.status().pending, 0);
});

test("full diagnostic snapshots above one file's 512 KiB budget upload without dropping records or frames", async (t) => {
  const f = fixture(t);
  const report = JSON.parse(gunzipSync(f.diagnostics.bundle()));
  const base = report.records[0];
  const { sanitizePayload } = require("../app/model-payload");
  report.records = Array.from({ length: 140 }, (_, i) => ({
    ...base,
    event: "model-payload",
    state: "request",
    traceId: i + 1,
    requestBody: sanitizePayload(
      {
        messages: [
          { role: "user", content: randomBytes(4800).toString("base64") },
        ],
      },
      "request",
    ),
  }));
  report.frames = Array.from({ length: 8 }, (_, i) => ({
    time: base.time,
    session: base.session,
    frame: i + 1,
    image: randomBytes(30000).toString("base64"),
  }));
  const buffer = sanitizeBundle(gzipSync(JSON.stringify(report)));
  assert(buffer.length > 512 * 1024);
  assert(buffer.length < maxReportBytes);
  f.diagnostics.bundle = () => buffer;
  await f.connect();
  f.control.online = false;
  assert.equal((await f.uploader.uploadNow()).problem, "network");
  assert.equal(f.uploader.status().pending, 1);
  f.restart();
  assert.equal(
    f.uploader.status().pending,
    1,
    "large queued report survives restart",
  );
  f.control.online = true;
  const state = await f.uploader.uploadNow();
  assert.equal(state.manualState, "succeeded");
  assert.equal(state.problem, "");
  assert.equal(state.pending, 0);
  assert.equal(f.writes().length, 1);
  assert.deepEqual([...f.files.values()][0], buffer);
  const uploaded = JSON.parse(gunzipSync(buffer));
  assert.equal(uploaded.records.length, report.records.length);
  assert.deepEqual(uploaded.frames, report.frames);
});

test("oversize and invalid snapshots are not misreported as folder permissions", async (t) => {
  for (const [buffer, problem] of [
    [Buffer.alloc(maxReportBytes + 1), "report-too-large"],
    [gzipSync(" ".repeat(6 * 1024 * 1024)), "report-too-large"],
    [Buffer.from("not a gzip report"), "invalid-report"],
    [gzipSync('{"schema":0}'), "invalid-report"],
  ]) {
    const f = fixture(t);
    await f.connect();
    f.diagnostics.bundle = () => buffer;
    const calls = f.calls.length;
    const state = await f.uploader.uploadNow();
    assert.equal(state.manualState, "failed");
    assert.equal(state.problem, problem);
    assert.equal(state.lastUpload, 0);
    assert.equal(f.calls.length, calls);
    assert(fs.statSync(f.uploader.stateFile).isFile());
  }
});

test("filesystem failures retain the queue and distinguish permission from disk capacity", async (t) => {
  for (const [code, problem] of [
    ["EACCES", "storage-permission"],
    ["EPERM", "storage-permission"],
    ["ENOSPC", "storage-full"],
    ["EDQUOT", "storage-full"],
    ["EIO", "storage-error"],
  ]) {
    const f = fixture(t);
    await f.connect();
    f.uploader.enqueue();
    const save = f.uploader.save.bind(f.uploader);
    f.uploader.save = () => {
      throw Object.assign(Error("private filesystem path"), { code });
    };
    const state = await f.uploader.uploadNow();
    assert.equal(state.problem, problem);
    assert.equal(state.manualState, "failed");
    assert.equal(state.pending, 1);
    assert.equal(state.lastUpload, 0);
    assert(!JSON.stringify(state).includes("private filesystem path"));
    assert.equal(f.writes().length, 0);
    f.uploader.save = save;
    assert.equal((await f.uploader.uploadNow()).manualState, "succeeded");
  }
});

test("manual upload joins an active upload, coalesces clicks, and captures intervening records", async (t) => {
  const f = fixture(t);
  await f.connect();
  const blocked = Promise.withResolvers();
  f.control.hook = async () => blocked.promise;
  const automatic = f.uploader.flush();
  const manual = f.uploader.uploadNow();
  assert.equal(f.uploader.uploadNow(), manual);
  assert.equal(f.uploader.status().manualState, "uploading");
  f.diagnostics.record("task", { state: "paused", durationMs: 117 });
  blocked.resolve();
  await automatic;
  assert.equal((await manual).manualState, "succeeded");
  assert.equal(f.writes().length, 2);
  const report = JSON.parse(gunzipSync([...f.files.values()].at(-1)));
  assert(report.records.some((row) => row.durationMs === 117));
});

test("manual upload retains private-repository consent and is revoked while waiting", async (t) => {
  const f = fixture(t);
  await f.uploader.uploadNow();
  assert.equal(f.calls.length, 0);
  await f.connect();
  f.repository.private = false;
  assert.equal((await f.uploader.uploadNow()).manualState, "failed");
  assert.equal(f.writes().length, 0);
  f.repository.private = true;
  f.advance();
  const blocked = Promise.withResolvers();
  f.control.hook = async () => blocked.promise;
  const automatic = f.uploader.flush();
  const manual = f.uploader.uploadNow();
  const disconnecting = f.uploader.disconnect();
  blocked.resolve();
  await Promise.all([automatic, manual, disconnecting]);
  assert.equal(f.writes().length, 0);
  assert.equal(f.uploader.status().manualState, "");
  assert.equal(f.uploader.status().connected, false);
});

test("lost upload responses reconcile the content hash without duplicate commits", async (t) => {
  const f = fixture(t);
  await f.connect();
  f.control.lostResponse = true;
  await f.uploader.flush();
  assert.equal(f.uploader.status().pending, 1);
  f.restart();
  f.advance();
  await f.uploader.flush();
  assert.equal(f.writes().length, 1);
  assert.equal(f.uploader.status().pending, 0);
});

test("the outbox is bounded and tampered reports never reach GitHub", async (t) => {
  const f = fixture(t);
  await f.connect();
  f.control.online = false;
  for (let i = 0; i < 20; i++) {
    f.diagnostics.record("voice-final", { count: i });
    f.uploader.changed("voice-final");
    f.advance(16 * 60000);
    await f.uploader.flush();
  }
  assert.equal(f.uploader.status().pending, maxReports);
  const outbox = path.join(f.args.directory, "outbox");
  for (const file of fs.readdirSync(outbox)) fs.rmSync(path.join(outbox, file));
  const report = JSON.parse(gunzipSync(f.diagnostics.bundle()));
  report.key = "MUST-NOT-UPLOAD";
  report.records[0].message = "MUST-NOT-UPLOAD";
  const malicious = gzipSync(JSON.stringify(report));
  fs.writeFileSync(
    path.join(outbox, digest(malicious) + ".json.gz"),
    malicious,
  );
  f.restart();
  assert.equal(f.uploader.status().pending, 0);
  assert.equal(fs.readdirSync(outbox).length, 0);
  f.control.online = true;
  f.advance(16 * 60000);
  await f.uploader.flush();
  assert.equal(
    gunzipSync([...f.files.values()][0])
      .toString()
      .includes("MUST-NOT-UPLOAD"),
    false,
  );
});

test("pause persists, resume uploads backlog, and disconnect stops further requests", async (t) => {
  const f = fixture(t);
  await f.connect();
  f.uploader.pause(true);
  f.restart();
  const count = f.calls.length;
  await f.uploader.flush();
  assert.equal(f.calls.length, count);
  f.uploader.pause(false);
  await f.uploader.flush();
  assert.equal(f.writes().length, 1);
  await f.uploader.disconnect();
  assert.equal(f.control.forgot, 1);
  f.restart();
  f.advance();
  const lastCount = f.calls.length;
  await f.uploader.flush();
  assert.equal(f.calls.length, lastCount);
  assert.equal(f.uploader.status().connected, false);
});

test("pausing while privacy verification is in flight prevents the subsequent write", async (t) => {
  const f = fixture(t);
  await f.connect();
  let release;
  f.control.hook = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = f.uploader.flush();
  f.uploader.pause(true);
  release();
  await pending;
  assert.equal(f.writes().length, 0);
  assert.equal(f.uploader.status().phase, "paused");
});

test("cancelling a device login ignores its late result and clears the code", async (t) => {
  const f = fixture(t);
  let release;
  f.client.login = ({ onCode }) => {
    onCode("ABCD-1234");
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  f.uploader.connect();
  assert.equal(f.uploader.status().code, "ABCD-1234");
  const disconnected = f.uploader.disconnect();
  release();
  await disconnected;
  assert.equal(f.uploader.status().code, "");
  assert.equal(f.uploader.status().connected, false);
  assert.equal(f.calls.length, 0);
});

test("a changed upload destination does not reuse consent", async (t) => {
  const f = fixture(t);
  await f.connect();
  f.args.build = normalizeBuild({ ...build, uploadRepositoryId: 456 });
  f.restart();
  await f.uploader.flush();
  assert.equal(f.uploader.status().connected, false);
  assert.equal(f.writes().length, 0);
});

test("report sanitization is deterministic, bounded, and removes arbitrary metadata", (t) => {
  const f = fixture(t);
  const report = JSON.parse(gunzipSync(f.diagnostics.bundle()));
  report.build.token = "SECRET";
  report.path = "SECRET";
  report.records.push(null);
  const result = sanitizeBundle(gzipSync(JSON.stringify(report)));
  assert.equal(result.equals(sanitizeBundle(result)), true);
  assert.equal(gunzipSync(result).toString().includes("SECRET"), false);
  assert.throws(() => sanitizeBundle(gzipSync(Buffer.alloc(5 * 1024 * 1024))));
});

test("helper environment ignores ambient credentials, hosts, debug output, and shell customization", () => {
  const env = helperEnvironment("/isolated/gh", {
    HOME: "/home/user",
    PATH: "/usr/bin",
    GH_TOKEN: "SECRET",
    GITHUB_TOKEN: "SECRET",
    GH_DEBUG: "api",
    GH_HOST: "evil.test",
    GH_BROWSER: "command",
    GH_CONFIG_DIR: "/other",
    GH_FORCE_TTY: "1",
    GH_REFRESH_LOG: "/leak",
    GIT_CONFIG_GLOBAL: "/other",
    BROWSER: "command",
  });
  assert.equal(env.HOME, "/home/user");
  assert.equal(env.GH_HOST, "github.com");
  assert.equal(env.GH_CONFIG_DIR, "/isolated/gh");
  assert.equal(JSON.stringify(env).includes("SECRET"), false);
  for (const name of [
    "GH_DEBUG",
    "GH_BROWSER",
    "GH_FORCE_TTY",
    "GH_REFRESH_LOG",
    "GIT_CONFIG_GLOBAL",
    "BROWSER",
  ])
    assert.equal(env[name], undefined);
});

test("only a one-time device code and bounded HTTP status are parsed from helper output", () => {
  assert.equal(
    deviceCode("! First copy your one-time code: ABCD-1234\nprivate output"),
    "ABCD-1234",
  );
  assert.equal(deviceCode("token: ghp_SECRET https://evil.test/ABCD-1234"), "");
  assert.equal(
    deviceCode(
      "! First copy your one-time code: \u001b[1mABCD-1234\u001b[0m\r\n",
    ),
    "ABCD-1234",
  );
  assert.equal(
    deviceCode("! One-time code (ABCD-1234) copied to clipboard\n"),
    "ABCD-1234",
  );
  assert.deepEqual(
    apiResponse(
      'HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{"private":true}',
      "",
      0,
    ),
    { status: 200, data: { private: true } },
  );
  assert.deepEqual(
    apiResponse('{"message":"not found"}', "gh: Not Found (HTTP 404)", 1),
    { status: 404, data: { message: "not found" } },
  );
  assert.throws(
    () => apiResponse("secret", "private error", 1),
    (error) => error.code === "network" && !error.message.includes("private"),
  );
});

test("Mac system proxies reach the helper without overriding explicit proxy settings", async () => {
  const seen = [];
  const resolve = async (url) => {
    seen.push(url);
    return "PROXY 127.0.0.1:7890; DIRECT";
  };
  const env = await helperProxyEnvironment(
    "/isolated",
    {},
    resolve,
    "https://github.com",
  );
  assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:7890");
  assert.deepEqual(seen, ["https://github.com"]);
  assert.equal(
    (
      await helperProxyEnvironment(
        "/isolated",
        { HTTPS_PROXY: "http://explicit:80" },
        assert.fail,
        "https://github.com",
      )
    ).HTTPS_PROXY,
    "http://explicit:80",
  );
  assert.equal(
    (
      await helperProxyEnvironment(
        "/isolated",
        {},
        async () => "DIRECT",
        "https://github.com",
      )
    ).HTTPS_PROXY,
    undefined,
  );
  assert.equal(
    (
      await helperProxyEnvironment(
        "/isolated",
        {},
        async () => "SOCKS5 [::1]:1080",
        "https://github.com",
      )
    ).HTTPS_PROXY,
    "socks5://[::1]:1080",
  );
  await assert.rejects(
    helperProxyEnvironment(
      "/isolated",
      {},
      async () => "PROXY user:SECRET@evil:80",
      "https://github.com",
    ),
    (error) =>
      error.code === "proxy-unsupported" && !error.message.includes("SECRET"),
  );
});

test("login startup, network, expiry and helper failures are not mislabeled as missing authorization", () => {
  for (const [stderr, shown, exitCode, expected] of [
    [
      'failed to authenticate via web browser: Post "https://github.com/login/device/code": dial tcp PRIVATE-IP: connection refused',
      false,
      1,
      "network",
    ],
    ["proxyconnect tcp: Bad Gateway", false, 1, "network"],
    ["context deadline exceeded", false, 1, "timeout"],
    ["expired_token", true, 1, "auth-expired"],
    ["access_denied", true, 1, "auth-denied"],
    ["", false, null, "helper-start"],
    ["PRIVATE-ERROR", false, 1, "auth-start"],
    ["PRIVATE-ERROR", true, 1, "auth-incomplete"],
  ])
    assert.equal(loginFailure(stderr, shown, exitCode), expected);
});

test("code-request failure never opens a browser that requires an unavailable code", async (t) => {
  const opened = [],
    events = [];
  const f = fixture(t, {
    openBrowser: async (code) => {
      opened.push(code);
    },
    onAuth: (event) => events.push(event),
  });
  f.client.login = async () => {
    throw new DiagnosticFailure("network");
  };
  await f.connect();
  await f.uploader.openAuthorization();
  assert.deepEqual(opened, []);
  assert.equal(f.uploader.status().browser, "");
  assert.equal(f.uploader.status().problem, "network");
  assert.equal(f.uploader.status().connected, false);
  assert.ok(events.some((e) => e.reason === "network"));
});

test("connection publishes and copies the code before opening the browser", async (t) => {
  const order = [];
  const f = fixture(t, {
    onChange: (state) => {
      if (state.code) order.push("visible");
    },
    onCode: () => order.push("copied"),
    openBrowser: async (code) => {
      assert.equal(code, "ABCD-1234");
      order.push("opened");
    },
  });
  await f.connect();
  assert.ok(order.indexOf("visible") < order.indexOf("copied"));
  assert.ok(order.indexOf("copied") < order.indexOf("opened"));
});

test("browser failure keeps the device code available for manual authorization", async (t) => {
  let finish;
  const f = fixture(t, {
    openBrowser: async () => {
      throw Error("PRIVATE-OS-ERROR");
    },
  });
  f.client.login = async ({ onCode }) => {
    onCode("ABCD-1234");
    await new Promise((resolve) => {
      finish = resolve;
    });
  };
  f.uploader.connect();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.uploader.status().browser, "failed");
  assert.equal(f.uploader.status().code, "ABCD-1234");
  assert.equal(f.uploader.status().phase, "authorizing");
  assert.equal(JSON.stringify(f.uploader.status()).includes("PRIVATE"), false);
  finish();
  await f.uploader.auth;
});

test("plaintext fallback credentials are deleted and unrelated CLI configuration is preserved", (t) => {
  const f = fixture(t);
  const config = path.join(f.directory, "helper");
  fs.mkdirSync(config);
  const sibling = path.join(f.directory, "unrelated-gh.yml");
  fs.writeFileSync(sibling, "UNCHANGED");
  const client = createGitHubClient({
    executable: "/missing/gh",
    directory: config,
  });
  fs.writeFileSync(
    path.join(config, "hosts.yml"),
    "github.com:\n    user: tester\n    oauth_token: SECRET\n",
  );
  assert.equal(client.ready(), false);
  assert.equal(fs.existsSync(path.join(config, "hosts.yml")), false);
  fs.writeFileSync(
    path.join(config, "hosts.yml"),
    "github.com:\n    user: tester\n    users:\n        tester: {}\n",
  );
  assert.equal(client.ready(), true);
  client.forget();
  assert.equal(fs.readFileSync(sibling, "utf8"), "UNCHANGED");
});

test("official helper login parses chunked codes, uses pipes, and refuses plaintext fallback", async (t) => {
  for (const plaintext of [false, true]) {
    const f = fixture(t);
    const directory = path.join(f.directory, "auth-helper");
    const codes = [];
    const client = createGitHubClient({
      executable: "/bundle/gh",
      directory,
      spawnProcess(executable, args, options) {
        assert.equal(executable, "/bundle/gh");
        assert.equal(args.includes("--insecure-storage"), false);
        assert.deepEqual(options.stdio, ["pipe", "pipe", "pipe"]);
        assert.equal(options.env.GH_CONFIG_DIR, directory);
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = new PassThrough();
        child.kill = () => child.emit("close", 1);
        setImmediate(() => {
          child.stderr.write("! First copy your one-time code: ABCD-");
          child.stderr.write(
            "1234\nOpen this URL to continue in your web browser: https://github.com/login/device\n",
          );
          fs.writeFileSync(
            path.join(directory, "hosts.yml"),
            "github.com:\n    user: tester\n" +
              (plaintext ? "    oauth_token: SECRET\n" : ""),
          );
          if (plaintext)
            child.stderr.write(
              "! Authentication credentials saved in plain text\n",
            );
          child.emit("close", 0);
        });
        return child;
      },
    });
    const login = client.login({ onCode: (code) => codes.push(code) });
    if (plaintext) {
      await assert.rejects(
        login,
        (error) =>
          error.code === "secure-storage" && !error.message.includes("SECRET"),
      );
      assert.equal(fs.existsSync(directory), false);
    } else {
      await login;
      assert.equal(client.ready(), true);
    }
    assert.deepEqual(codes, ["ABCD-1234"]);
  }
});

test("device-code deadline fails promptly, but stops once a code arrives", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const stream of [null, "stderr", "stdout"]) {
    const f = fixture(t);
    const controller = new AbortController();
    let child,
      killed = false;
    const codes = [];
    const client = createGitHubClient({
      executable: "/bundle/gh",
      directory: path.join(f.directory, "helper"),
      spawnProcess() {
        child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = new PassThrough();
        child.kill = () => {
          killed = true;
          child.emit("close", null);
        };
        return child;
      },
    });
    const login = client.login({
      signal: controller.signal,
      onCode: (code) => codes.push(code),
    });
    const rejected = assert.rejects(
      login,
      (error) => error.code === (stream ? "cancelled" : "auth-code-timeout"),
    );
    await new Promise((resolve) => setImmediate(resolve));
    if (stream) {
      child[stream].write("! First copy your one-time code: \u001b[1mABCD-");
      child[stream].write("1234\u001b[0m\n");
      assert.deepEqual(codes, ["ABCD-1234"]);
    }
    t.mock.timers.tick(45001);
    assert.equal(killed, !stream);
    if (stream) controller.abort();
    await rejected;
    assert.equal(client.ready(), false);
  }
});
