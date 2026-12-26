const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { gunzipSync } = require("node:zlib");
const { dispatchScroll } = require("../app/scroll-dispatch");
const { traceEntry } = require("../app/windows/trace");
const { createDiagnostics, sanitizeBundle } = require("../app/diagnostics");

test("scroll packet and foreground receipt survive the actual main trace mapper and upload sanitization", async (t) => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "anydive-scroll-audit-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const diagnostics = createDiagnostics({
    directory,
    build: { channel: "internal" },
    version: "test",
  });
  const receipt = {};
  const native = {
    builder: "quartz-fixed",
    units: "pixel",
    wheelCount: 1,
    eventType: 22,
    pointDelta: [-450, 0],
    location: [-500, 600],
    flags: 0,
    tap: 0,
    secret: "PRIVATE_PACKET",
  };
  await dispatchScroll(
    { active: () => process.pid + 1, scroll: () => native },
    { dy: 450 },
    { x: -500, y: 600 },
    { x: -1000, y: 0, width: 1000, height: 1000 },
    receipt,
  );
  receipt.scroll.secret = "PRIVATE_RECEIPT";
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf("function recordPlanner(entry, key) {");
  const end = source.indexOf("function cropNativeImage(", start);
  assert(start >= 0 && end > start);
  const ctx = {
    diagnostics,
    plannerView: undefined,
    require: createRequire(require.resolve("../app/main")),
    diagnose: (event, data) => diagnostics.record(event, data),
  };
  vm.runInNewContext(
    source.slice(start, end) + "\nglobalThis.record = recordPlanner;",
    ctx,
  );
  ctx.record({
    frame: 34,
    state: "executed",
    commands: "scroll 500,500,450",
    scroll: receipt.scroll,
  });
  diagnostics.record("action", {
    action: "scroll",
    state: "unverified",
    scrollResult: "unchanged",
    count: 1,
  });
  diagnostics.record("action", {
    action: "scroll",
    state: "observing",
    scrollResult: "pending",
    scrollInput: "wheel",
    durationMs: 132,
    observations: 1,
    count: 0,
  });
  const report = JSON.parse(
    gunzipSync(sanitizeBundle(sanitizeBundle(diagnostics.bundle()))),
  );
  const [row, observation, settling] = report.records;
  assert.equal(row.scroll.state, "dispatched");
  assert.equal(row.scroll.externalForeground, true);
  assert.deepEqual(row.scroll.normalized, [500, 600]);
  assert.deepEqual(row.scroll.delta, [450, 0]);
  assert.deepEqual(row.scroll.native.pointDelta, [-450, 0]);
  assert.deepEqual(row.scroll.native.location, [-500, 600]);
  assert.equal(row.scroll.native.builder, "quartz-fixed");
  assert.equal(row.scroll.native.flags, 0);
  assert.equal(row.scroll.native.tap, 0);
  assert.equal(observation.scrollResult, "unchanged");
  assert.equal(observation.state, "unverified");
  assert.equal(settling.state, "observing");
  assert.equal(settling.scrollResult, "pending");
  assert.equal(settling.durationMs, 132);
  assert.equal(settling.observations, 1);
  assert.equal(settling.scrollInput, "wheel");
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});

test("trace drops invalid geometry, deltas and unbounded native metadata instead of exposing it", () => {
  const valid = {
    state: "dispatched",
    target: [50, 50],
    normalized: [50, 50],
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    delta: [300, 0],
  };
  for (const value of [
    { ...valid, delta: [Infinity, 0] },
    { ...valid, target: [NaN, 1] },
    { ...valid, normalized: [1001, 50] },
  ])
    assert.equal(traceEntry({ scroll: value }).scroll, undefined);
  const traced = traceEntry({
    scroll: {
      ...valid,
      native: { builder: "PRIVATE_PATH", headers: "PRIVATE_KEY" },
    },
  });
  assert(traced.scroll);
  assert.equal(traced.scroll.native, undefined);
  assert.doesNotMatch(JSON.stringify(traced), /PRIVATE/);
});
