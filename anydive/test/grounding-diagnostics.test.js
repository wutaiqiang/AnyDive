const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gunzipSync } = require("node:zlib");
const { traceEntry } = require("../app/windows/trace");
const { createDiagnostics, sanitizeBundle } = require("../app/diagnostics");
const { normalizeBuild } = require("../app/build-info");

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
  assert.equal(row.grounding.votes, 3);
  assert.equal(row.grounding.targetVotes, 2);
  assert.deepEqual(row.grounding.grid, [2, 2]);
  assert.deepEqual(row.grounding.imageSize, [1440, 933]);
  assert.equal(invalid.clickPoint, undefined);
  assert.equal(invalid.grounding, undefined);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});
