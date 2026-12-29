const { randomUUID } = require("node:crypto");
// Monotonic values belong to ONE process lifetime, not restored history.
const clockSession = randomUUID();
// A startup observation, not a live clock. Never use wall time for input leases.
let snapshot;
function readSystemTime(
  date = new Date(),
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  const pad = (n, width = 2) => String(n).padStart(width, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return Object.freeze({
    observed:
      "application-startup-only; not the current time of later requests",
    utc: date.toISOString(),
    local: `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`,
    timeZone: zone || null,
    utcOffsetMinutes: offset === 0 ? 0 : offset,
  });
}
function initializeSystemTime(read = readSystemTime) {
  return (snapshot ??= Object.freeze(read()));
}
function startupSystemTime() {
  return snapshot;
}
function decisionTime() {
  return {
    clockSession,
    wallTimeMs: Date.now(),
    monotonicMs: performance.now(),
    policy:
      "wallTimeMs/wallTime and historical dialogue time are Unix epoch ms. Live capture, ASR, goal/effect and executionCycle times are process-monotonic ms unless explicitly labeled otherwise. Compare monotonic values only within the same clockSession; never subtract them from wall time. Missing times are unknown. Later recognition, analysis or compaction does not refresh source evidence; source/frame/goal versions still govern validity.",
  };
}
// Only project measured events, never infer speech end from transcript arrival
// or finalMs=0. Other adapters without event times simply omit these fields.
function inputTiming(metrics) {
  if (!metrics) return;
  const fields = Object.fromEntries(
    [
      ["speechStartAt", metrics.start],
      ["speechEndAt", metrics.speechEndAt],
      ["firstCaptionAt", metrics.firstCaptionAt],
      ["recognitionFinalAt", metrics.finalAt],
      ["reportedAt", metrics.reportedAt],
    ].filter(([, value]) => Number.isFinite(value) && value >= 0),
  );
  if (!Object.keys(fields).length) return;
  return {
    clock: "process-monotonic-ms",
    clockSession:
      typeof metrics.clockSession === "string" && metrics.clockSession
        ? metrics.clockSession.slice(0, 80)
        : clockSession,
    ...fields,
    ...(metrics.partial === true && { tentative: true }),
  };
}
module.exports = {
  readSystemTime,
  initializeSystemTime,
  startupSystemTime,
  decisionTime,
  inputTiming,
  clockSession,
};
