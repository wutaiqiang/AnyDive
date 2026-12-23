const { redact } = require("../freefall/redact");

const timingKeys = [
  "capture",
  "encode",
  "headers",
  "firstToken",
  "firstAction",
  "network",
  "execution",
  "total",
  "tokens",
];
function timing(value) {
  if (!value || typeof value !== "object") return;
  const result = {};
  for (const key of timingKeys) {
    const n = value[key];
    if (Number.isFinite(n) && n >= 0) result[key] = Math.round(n);
  }
  return Object.keys(result).length ? result : undefined;
}

// Only send display fields to the bar. Neither the request nor the provider
// response object belongs in the renderer.
function traceEntry(row, key) {
  const clean = (value) =>
    redact(value || "", key)
      .replace(/\b[a-z][\w+.-]*:(?:\\?\/){2}[^\s"'<>]*/gi, "[url]")
      .replace(/\bdata:[^\s"'<>]+/gi, "[data]")
      .replace(
        /((?:password|passwd|secret|token|api[_ -]?key)["']?\s*[:=]\s*["']?)[^\r\n"']+/gi,
        "$1[redacted]",
      );
  return {
    frame: row.frame,
    win32Error:
      Number.isInteger(row.win32Error) &&
      row.win32Error > 0 &&
      row.win32Error <= 0xffffffff
        ? row.win32Error
        : undefined,
    intent: ["task", "redirect"].includes(row.intent) ? row.intent : undefined,
    model: clean(row.model).slice(0, 120),
    state: row.state,
    elapsed: row.elapsed,
    completed: row.completed,
    requested: row.requested,
    partial: row.partial,
    line: row.line,
    detail: clean(row.detail).slice(0, 500),
    commands: clean(row.commands).trim().slice(0, 16000),
    discarded: clean(row.discarded).slice(0, 16000),
    answer: clean(row.answer).slice(0, 16000),
    output: clean(row.output).slice(0, 16000),
    timing: timing(row.timing),
  };
}
module.exports = { traceEntry };
