// Count total silence including VAD endpointing, not another fixed delay
// after every ASR result. These are policy settings, not measured latencies.
const { incomplete } = require("./pilot/turn-policy");
const { turnStopCommand } = require("./interaction");
const { spokenControl } = require("./partial-speech");
function silenceMs(text) {
  const value = String(text || "").trim();
  if (turnStopCommand(value) || spokenControl.test(value)) return 0;
  if (
    incomplete(value) ||
    /(?:[,，、:：]|我想|我说|你先|先把|等我|让我想想)$/u.test(value)
  )
    return 1200;
  // A grammatically complete ASR segment can still be the first clause of
  // one instruction. Keep a continuation window for ALL ordinary utterances;
  // a short clause is not permission to start executing sooner. The adapters
  // retain the group and reset its silence when speech resumes. Speculation
  // during this window remains read-only; only the merged final may submit.
  return 1000;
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
