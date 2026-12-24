#!/usr/bin/env node
// Replay recorded desktop cases and print click accuracy, false clicks,
// duplicate clicks and latency percentiles.
//   node scripts/eval-replay.js benchmarks/replay/sample.jsonl [--radius 40] [--json]
const fs = require("node:fs");
const { parseJsonl, evaluate } = require("../app/eval-replay");

const args = process.argv.slice(2);
const file = args.find((arg) => !arg.startsWith("--"));
if (!file) {
  console.error(
    "Usage: node scripts/eval-replay.js <cases.jsonl> [--radius 40] [--json]",
  );
  process.exit(1);
}
const radiusIndex = args.indexOf("--radius");
const radius = radiusIndex >= 0 ? Number(args[radiusIndex + 1]) || 40 : 40;
const cases = parseJsonl(fs.readFileSync(file, "utf8"));
const report = evaluate(cases, { radius });
if (args.includes("--json")) {
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} else {
  const percent = (value) => (value * 100).toFixed(1) + "%";
  console.log("Cases: " + report.total);
  console.log(
    "Click hit rate: " +
      percent(report.hitRate) +
      " (" +
      report.hits +
      "/" +
      report.targets +
      ")",
  );
  console.log(
    "False clicks: " +
      report.falseClicks +
      " (" +
      percent(report.falseClickRate) +
      ")",
  );
  console.log(
    "Duplicate clicks: " +
      report.duplicates +
      " (" +
      percent(report.duplicateRate) +
      ")",
  );
  console.log(
    "Latency p50/p95: " +
      Math.round(report.latency.p50) +
      " ms / " +
      Math.round(report.latency.p95) +
      " ms",
  );
  console.log(
    "Within " +
      report.latency.limitMs +
      " ms: " +
      report.latency.underLimit +
      "/" +
      report.latency.count +
      " · Within " +
      report.latency.targetMs +
      " ms: " +
      report.latency.underTarget +
      "/" +
      report.latency.count,
  );
}
