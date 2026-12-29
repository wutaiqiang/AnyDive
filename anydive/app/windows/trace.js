const { redact } = require("../freefall/redact");

const timingKeys = [
  "capture",
  "encode",
  "headers",
  "firstToken",
  "firstAction",
  "network",
  "cached",
  "grounding",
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
  const coordinate = (value) =>
    Number.isFinite(value) && value >= 0 && value <= 1000
      ? Math.round(value)
      : undefined;
  const confidence = (value) =>
    Number.isFinite(value)
      ? Math.round(Math.min(1, Math.max(0, value)) * 100) / 100
      : undefined;
  const grounding = (value) => {
    if (!value || typeof value !== "object") return;
    const crops = Array.isArray(value.crops)
      ? value.crops.slice(0, 16).map((item) => ({
          crop: Number.isInteger(item?.crop) ? item.crop : undefined,
          state: ["point", "none", "error", "invalid", "cancelled"].includes(
            item?.state,
          )
            ? item.state
            : undefined,
          x: coordinate(item?.x),
          y: coordinate(item?.y),
          confidence: confidence(item?.confidence),
          output: clean(item?.output).slice(0, 300),
          detail: clean(item?.detail).slice(0, 160),
        }))
      : undefined;
    return {
      source: ["consensus", "single", "refined", "zoom", "planner"].includes(
        value.source,
      )
        ? value.source
        : undefined,
      rejection: [
        "uncorroborated-shift",
        "ambiguous-votes",
        "conflicting-lanes",
        "grounding-timeout",
        "uncorroborated-zoom-shift",
      ].includes(value.rejection)
        ? value.rejection
        : undefined,
      budgetReason: [
        "deadline",
        "quorum",
        "settled",
        "no-winner",
        "cancelled",
      ].includes(value.budgetReason)
        ? value.budgetReason
        : undefined,
      recovery:
        typeof value.recovery === "boolean" ? value.recovery : undefined,
      path: ["local", "expanded", "timeout"].includes(value.path)
        ? value.path
        : undefined,
      localSource: ["attention", "planner"].includes(value.localSource)
        ? value.localSource
        : undefined,
      wideningReason: ["slow-local", "local-shift", "local-miss"].includes(
        value.wideningReason,
      )
        ? value.wideningReason
        : undefined,
      x: coordinate(value.x),
      y: coordinate(value.y),
      confidence: confidence(value.confidence),
      votes:
        Number.isInteger(value.votes) && value.votes >= 0
          ? value.votes
          : undefined,
      targetVotes:
        Number.isInteger(value.targetVotes) && value.targetVotes >= 0
          ? value.targetVotes
          : undefined,
      found:
        Number.isInteger(value.found) && value.found >= 0
          ? value.found
          : undefined,
      none:
        Number.isInteger(value.none) && value.none >= 0
          ? value.none
          : undefined,
      answered:
        Number.isInteger(value.answered) && value.answered >= 0
          ? value.answered
          : undefined,
      settled:
        Number.isInteger(value.settled) && value.settled >= 0
          ? value.settled
          : undefined,
      cropCount:
        Number.isInteger(value.cropCount) && value.cropCount >= 0
          ? value.cropCount
          : undefined,
      failed:
        Number.isInteger(value.failed) && value.failed >= 0
          ? value.failed
          : undefined,
      invalid:
        Number.isInteger(value.invalid) && value.invalid >= 0
          ? value.invalid
          : undefined,
      grid:
        Array.isArray(value.grid) &&
        value.grid.length === 2 &&
        value.grid.every((n) => Number.isInteger(n) && n > 0)
          ? value.grid
          : undefined,
      imageSize:
        Array.isArray(value.imageSize) &&
        value.imageSize.length === 2 &&
        value.imageSize.every((n) => Number.isInteger(n) && n > 0)
          ? value.imageSize
          : undefined,
      original: value.original
        ? {
            x: coordinate(value.original.x),
            y: coordinate(value.original.y),
          }
        : undefined,
      box:
        Array.isArray(value.box) &&
        value.box.length === 4 &&
        value.box.every((n) => coordinate(n) !== undefined)
          ? value.box.map(coordinate)
          : undefined,
      label:
        typeof value.label === "string"
          ? clean(value.label).slice(0, 80)
          : undefined,
      role: ["navigation", "action"].includes(value.role)
        ? value.role
        : undefined,
      detail: clean(value.detail).slice(0, 300),
      crops,
    };
  };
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
    ...(row.screenProgress && {
      screenProgress: {
        afterFrame: row.screenProgress.afterFrame,
        lastPassiveActionDurationMs:
          row.screenProgress.lastPassiveActionDurationMs,
        comparisonIntervalMs: row.screenProgress.comparisonIntervalMs,
        consecutiveNoObviousChange:
          row.screenProgress.consecutiveNoObviousChange,
        totalPassiveActionDurationMs:
          row.screenProgress.totalPassiveActionDurationMs,
        totalLowDifferenceComparisonIntervalMs:
          row.screenProgress.totalLowDifferenceComparisonIntervalMs,
        meanPixelDifference: row.screenProgress.meanPixelDifference,
        noObviousChange: row.screenProgress.noObviousChange === true,
        measurement: "96x60 grayscale thumbnail comparison",
      },
    }),
    line: row.line,
    changed: typeof row.changed === "boolean" ? row.changed : undefined,
    detail: clean(row.detail).slice(0, 500),
    commands: clean(row.commands).trim().slice(0, 16000),
    discarded: clean(row.discarded).slice(0, 16000),
    answer: clean(row.answer).slice(0, 16000),
    output: clean(row.output).slice(0, 16000),
    speculate: ["partial", "final"].includes(row.speculate)
      ? row.speculate
      : undefined,
    prefill: ["warm", "miss", "off"].includes(row.prefill)
      ? row.prefill
      : undefined,
    grounding: grounding(row.grounding),
    pointer: require("../pilot/pointer-receipt").pointerReceipt(row.pointer),
    scroll: require("../pilot/pointer-receipt").scrollReceipt(row.scroll),
    clickPoint:
      Array.isArray(row.clickPoint) &&
      row.clickPoint.length === 2 &&
      row.clickPoint.every((v) => coordinate(v) !== undefined)
        ? row.clickPoint.map(coordinate)
        : undefined,
    timing: timing(row.timing),
  };
}
module.exports = { traceEntry };
