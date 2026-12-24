// Offline replay metrics for recorded desktop tasks.
//
// Each JSONL line records a task goal, the expected click target (normalized
// 0..1000, or null when nothing should be clicked) and what the agent did:
//   {"goal":"click 发送","expected":{"x":100,"y":200},
//    "predicted":{"x":98,"y":205,"clicks":1,"latencyMs":420}}
// The evaluator reports click hit rate, false-click rate, duplicate clicks and
// latency percentiles so accuracy/latency changes are measurable.
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const { BUDGETS } = require("./harness/budget");

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function percentile(values, fraction) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const index = clamp(
    Math.ceil(fraction * sorted.length) - 1,
    0,
    sorted.length - 1,
  );
  return sorted[index];
}

function parseCase(line, index = 0) {
  const record = typeof line === "string" ? JSON.parse(line) : line;
  if (!record || typeof record !== "object")
    throw Error("Invalid replay case at line " + (index + 1));
  const point = (value) => {
    if (value == null) return null;
    const x = Number(value.x),
      y = Number(value.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: clamp(x, 0, 1000), y: clamp(y, 0, 1000) };
  };
  const predicted = point(record.predicted);
  const clicks = Number(
    record.predicted?.clicks ?? record.clicks ?? (predicted ? 1 : 0),
  );
  const latencyMs = Number(
    record.predicted?.latencyMs ?? record.latencyMs ?? NaN,
  );
  const interrupted = record.interrupted === true;
  return {
    goal: String(record.goal ?? ""),
    expected: point(record.expected),
    predicted,
    clicks: Number.isFinite(clicks) ? Math.max(0, Math.round(clicks)) : 0,
    latencyMs: Number.isFinite(latencyMs) ? latencyMs : null,
    interrupted,
  };
}

function evaluate(cases, { radius = 40 } = {}) {
  const list = cases.map((item, index) => parseCase(item, index));
  const latencies = [];
  let hits = 0,
    misses = 0,
    falseClicks = 0,
    duplicates = 0,
    correctSkips = 0,
    interrupted = 0;
  for (const item of list) {
    if (item.latencyMs != null) latencies.push(item.latencyMs);
    if (item.interrupted) interrupted++;
    if (item.clicks > 1) duplicates += item.clicks - 1;
    if (item.expected) {
      if (item.predicted && distance(item.expected, item.predicted) <= radius)
        hits++;
      else misses++;
    } else if (item.predicted) {
      falseClicks++;
    } else {
      correctSkips++;
    }
  }
  const total = list.length;
  const targets = hits + misses;
  return {
    total,
    targets,
    hits,
    misses,
    falseClicks,
    duplicates,
    correctSkips,
    interrupted,
    hitRate: targets ? hits / targets : 0,
    falseClickRate: total ? falseClicks / total : 0,
    duplicateRate: targets ? duplicates / targets : 0,
    latency: {
      count: latencies.length,
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      mean: latencies.length
        ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
        : 0,
      targetMs: BUDGETS.responseTargetMs,
      limitMs: BUDGETS.responseLimitMs,
      underTarget: latencies.filter((v) => v <= BUDGETS.responseTargetMs)
        .length,
      underLimit: latencies.filter((v) => v <= BUDGETS.responseLimitMs).length,
    },
  };
}

function parseJsonl(text) {
  const cases = [];
  for (const [index, line] of String(text || "")
    .split(/\r?\n/)
    .entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    try {
      cases.push(JSON.parse(trimmed));
    } catch {
      throw Error("Invalid JSON at line " + (index + 1));
    }
  }
  return cases;
}

module.exports = { parseCase, parseJsonl, percentile, evaluate, distance };
