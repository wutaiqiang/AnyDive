// Count total silence including VAD endpointing, not another fixed delay
// after every ASR result. These are policy settings, not measured latencies.
const { incomplete } = require("./pilot/turn-policy");
const { turnStopCommand, readOnly, smallTalk } = require("./interaction");
function silenceMs(text) {
  const value = String(text || "").trim();
  if (turnStopCommand(value)) return 0;
  if (
    incomplete(value) ||
    /(?:[,，、:：]|我想|我说|你先|先把|等我|让我想想)$/u.test(value)
  )
    return 850;
  if (readOnly(value) || smallTalk(value) || value.length > 30) return 600;
  return 420;
}
function remainingMs(callback, text, group, quiet, now) {
  const desired = Math.min(1200, Math.max(0, Number(callback?.(text)) || 0));
  const silence = Math.max(
    quiet * 32,
    (group.endpointMs || 0) + Math.max(0, now - group.end),
  );
  return Math.max(0, desired - silence);
}
module.exports = { silenceMs, remainingMs };
