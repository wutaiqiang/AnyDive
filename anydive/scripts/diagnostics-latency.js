#!/usr/bin/env node
// Reads only the explicitly supplied local export. Never uploads or opens
// private media. Printed JSON contains aggregate numeric timing/counters only.
const fs = require("node:fs");
const { gunzipSync } = require("node:zlib");
const { summarize } = require("../app/diagnostics-latency");
try {
  const args = process.argv.slice(2);
  if (args.length !== 1)
    throw Error(
      "Usage: node scripts/diagnostics-latency.js <diagnostics.jsonl | export.json | export.gz>",
    );
  const stat = fs.statSync(args[0]);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024)
    throw Error(
      "Diagnostic input must be a regular file no larger than 16 MiB.",
    );
  let data = fs.readFileSync(args[0]);
  if (data[0] === 0x1f && data[1] === 0x8b)
    data = gunzipSync(data, { maxOutputLength: 32 * 1024 * 1024 });
  const text = data.toString("utf8").trim();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text
      .split(/\r?\n/u)
      .filter((line) => line.trim())
      .map((line, index) => {
        try {
          return JSON.parse(line);
        } catch {
          throw Error("Invalid JSON at line " + (index + 1));
        }
      });
  }
  process.stdout.write(
    JSON.stringify(
      summarize(Array.isArray(parsed) ? parsed : parsed.records),
      null,
      2,
    ) + "\n",
  );
} catch (error) {
  // Parsing errors must not echo private text from a malformed JSON document.
  console.error(
    error.code
      ? "Could not read the local diagnostic file."
      : /^Invalid JSON at line|^Usage:|^Diagnostic input|^Expected at most/.test(
            error.message,
          )
        ? error.message
        : "Invalid diagnostic export.",
  );
  process.exitCode = 1;
}
