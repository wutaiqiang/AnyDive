const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseJsonl, percentile, evaluate } = require("../app/eval-replay");

test("percentile interpolates nearest-rank and handles empty input", () => {
  assert.equal(percentile([], 0.5), 0);
  assert.equal(percentile([10, 20, 30, 40], 0.5), 20);
  assert.equal(percentile([10, 20, 30, 40], 0.95), 40);
});

test("evaluate reports hit rate, false clicks, duplicates and latency", () => {
  const report = evaluate([
    {
      goal: "click send",
      expected: { x: 100, y: 200 },
      predicted: { x: 102, y: 204, clicks: 1, latencyMs: 400 },
    },
    {
      goal: "click save",
      expected: { x: 50, y: 50 },
      predicted: { x: 500, y: 500, clicks: 1, latencyMs: 600 },
    },
    { goal: "scroll", expected: null, predicted: null, latencyMs: 300 },
    {
      goal: "click false target",
      expected: null,
      predicted: { x: 10, y: 10, clicks: 1, latencyMs: 200 },
    },
    {
      goal: "click like",
      expected: { x: 800, y: 300 },
      predicted: { x: 800, y: 300, clicks: 3, latencyMs: 500 },
    },
  ]);
  assert.equal(report.total, 5);
  assert.equal(report.targets, 3);
  assert.equal(report.hits, 2);
  assert.equal(report.misses, 1);
  assert.equal(report.falseClicks, 1);
  assert.equal(report.duplicates, 2);
  assert.equal(report.correctSkips, 1);
  assert.equal(report.hitRate, 2 / 3);
  assert.equal(report.latency.p50, 400);
  assert.equal(report.latency.p95, 600);
  assert.equal(report.latency.limitMs, 1000);
  assert.equal(report.latency.targetMs, 500);
  assert.equal(report.latency.underLimit, 5);
  assert.equal(report.latency.underTarget, 4);
});

test("parseJsonl skips comments and reports bad lines", () => {
  const cases = parseJsonl('# comment\n{"goal":"a"}\n\n{"goal":"b"}');
  assert.equal(cases.length, 2);
  assert.throws(() => parseJsonl("{bad"), /Invalid JSON/);
});
