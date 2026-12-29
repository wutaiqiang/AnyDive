const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gunzipSync } = require("node:zlib");
const { traceEntry } = require("../app/windows/trace");
const { createDiagnostics, sanitizeBundle } = require("../app/diagnostics");
const { normalizeBuild } = require("../app/build-info");

test("typed completion stop reasons survive export without private blocker text", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-stop-audit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const diagnostics = createDiagnostics({
    directory: root,
    version: "0.1.0",
    build: normalizeBuild({ channel: "internal" }),
  });
  const reasons = [
    "grounding-unverified",
    "pending-question",
    "goal-blocked",
    "recovery-exhausted",
  ];
  for (const reason of reasons)
    diagnostics.record("task", {
      state: "paused",
      stage: "action",
      reason,
      goalId: 1,
      goalRevision: 9,
      count: 1,
      blockerText: "PRIVATE chat body",
    });
  diagnostics.record("task", {
    reason: "PRIVATE provider body",
    blockerText: "PRIVATE key",
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(diagnostics.bundle())));
  assert.deepEqual(
    report.records.slice(0, 4).map((row) => row.reason),
    reasons,
  );
  assert.equal(report.records[0].goalRevision, 9);
  assert.equal(report.records[0].count, 1);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});

test("grounding audit retains geometry, rejection and actual dispatch through sanitization", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-ground-audit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const diagnostics = createDiagnostics({
    directory: root,
    build: normalizeBuild({
      channel: "internal",
      tag: "internal-macos-20261225",
    }),
    version: "0.1.0",
  });
  const trace = traceEntry({
    state: "executed",
    clickPoint: [70, 720],
    pointer: {
      state: "dispatched",
      normalized: [70, 720],
      target: [-1342, 668],
      bounds: { x: -1440, y: 20, width: 1400, height: 900 },
      cursorBefore: [-1342, 668],
      cursorAfter: [-1342, 668],
      externalForeground: true,
      foregroundPid: 123,
      secret: "PRIVATE_KEY",
    },
    timing: { grounding: 821 },
    grounding: {
      source: "zoom",
      votes: 3,
      targetVotes: 2,
      recovery: true,
      path: "expanded",
      localSource: "attention",
      wideningReason: "slow-local",
      rejection: "uncorroborated-shift",
      original: { x: 69, y: 720 },
      x: 70,
      y: 720,
      imageSize: [1440, 933],
      grid: [2, 2],
      secret: "PRIVATE_KEY",
    },
  });
  diagnostics.record("planner", trace);
  diagnostics.record("planner", {
    clickPoint: [1001, 0],
    grounding: { imageSize: [-1, 20], grid: [99, 2], rejection: "PRIVATE_KEY" },
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(diagnostics.bundle())));
  const [row, invalid] = report.records;
  assert.deepEqual(row.clickPoint, [70, 720]);
  assert.deepEqual(row.pointer.target, [-1342, 668]);
  assert.equal(row.pointer.state, "dispatched");
  assert.equal(row.pointer.externalForeground, true);
  assert.equal(row.timing.grounding, 821);
  assert.equal(row.grounding.rejection, "uncorroborated-shift");
  assert.equal(row.grounding.recovery, true);
  assert.equal(row.grounding.path, "expanded");
  assert.equal(row.grounding.localSource, "attention");
  assert.equal(row.grounding.wideningReason, "slow-local");
  assert.equal(row.grounding.votes, 3);
  assert.equal(row.grounding.targetVotes, 2);
  assert.deepEqual(row.grounding.grid, [2, 2]);
  assert.deepEqual(row.grounding.imageSize, [1440, 933]);
  assert.equal(invalid.clickPoint, undefined);
  assert.equal(invalid.grounding, undefined);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});

test("location audit exports bounded geometry but not arbitrary frame data or labels", (t) => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "anydive-location-audit-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const diagnostics = createDiagnostics({
    directory: root,
    build: normalizeBuild({ channel: "internal" }),
    version: "0.1.0",
  });
  diagnostics.record("location-hint", {
    state: "shown",
    markerBox: [100, 200, 300, 80],
    displayBounds: {
      x: -1440,
      y: 20,
      width: 1400,
      height: 900,
      secret: "PRIVATE",
    },
    frameTime: 456,
    image: "PRIVATE",
    label: "PRIVATE",
    path: "PRIVATE",
  });
  diagnostics.record("location-hint", {
    state: "rejected",
    reason: "target-not-found",
    markerBox: [900, 0, 200, 40],
    displayBounds: { x: 0, y: 0, width: -1, height: 900 },
    frameTime: -3,
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(diagnostics.bundle())));
  assert.deepEqual(report.records[0].markerBox, [100, 200, 300, 80]);
  assert.equal(report.records[0].displayBounds.x, -1440);
  assert.equal(report.records[0].frameTime, 456);
  assert.equal(report.records[1].markerBox, undefined);
  assert.equal(report.records[1].displayBounds, undefined);
  assert.equal(report.records[1].frameTime, undefined);
  assert.equal(report.records[1].reason, "target-not-found");
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});

test("internal grounding audit retains disputed control labels and review ceilings without raw crop responses", (t) => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "anydive-grounding-labels-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const d = createDiagnostics({
    directory: root,
    build: normalizeBuild({ channel: "internal" }),
    version: "0.1.0",
  });
  d.record("planner", {
    grounding: {
      source: "planner",
      crops: [
        {
          state: "point",
          x: 300,
          y: 220,
          label: "搜索",
          role: "action",
          output: "PRIVATE_RESPONSE",
        },
        { state: "point", x: 500, y: 700, label: "请输入消息", role: "action" },
      ],
    },
  });
  d.record("viewport-feedback", {
    reviewBudgetMs: 5000,
    durationMs: 2700,
    reason: "viewport-unavailable",
    raw: "PRIVATE_RESPONSE",
  });
  const report = JSON.parse(gunzipSync(sanitizeBundle(d.bundle())));
  assert.deepEqual(
    report.records[0].grounding.crops.map((r) => r.label),
    ["搜索", "请输入消息"],
  );
  assert.equal(report.records[1].reviewBudgetMs, 5000);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_RESPONSE/);
});
