// Metadata only. Shared by the pipe receiver and BOTH diagnostic export passes.
// Never accept paths, stderr, PCM, transcripts, arbitrary exception strings or
// provider configuration here. These observations carry no command authority.
const phases = [
  "spawn",
  "import",
  "load",
  "warmup",
  "ready",
  "begin",
  "feed",
  "finish",
  "result",
  "end-queued",
  "end-received",
  "cancel",
  "suspend",
  "resume",
  "close",
  "error",
];
function cleanASR(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const out = {};
  for (const key of ["phase", "lastPhase"])
    if (phases.includes(value[key])) out[key] = value[key];
  if (
    ["started", "completed", "queued", "ready", "failed", "cancelled"].includes(
      value.state,
    )
  )
    out.state = value.state;
  if (["microphone", "system", "test"].includes(value.lane))
    out.lane = value.lane;
  if (["mlx", "torch-cpu"].includes(value.backend)) out.backend = value.backend;
  for (const key of ["runtimeVersion", "pythonVersion", "mlxVersion"])
    if (
      typeof value[key] === "string" &&
      /^\d+(?:\.\d+){1,3}$/.test(value[key])
    )
      out[key] = value[key];
  for (const key of [
    "workerId",
    "generation",
    "segmentId",
    "step",
    "workerElapsedMs",
    "durationMs",
    "progressAgeMs",
    "queueMs",
    "maxQueueMs",
    "queueDepth",
    "bufferedAudioMs",
    "inputAudioMs",
    "fedAudioMs",
    "sentAudioMs",
    "pendingPackets",
    "pendingAudioMs",
    "oldestPacketMs",
    "maxCreditWaitMs",
    "endWaitMs",
    "captionChars",
    "chunkMs",
    "contextMs",
    "maxTokens",
  ])
    if (Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= 1e9)
      out[key] = Math.round(value[key]);
  for (const key of ["final", "reusePrefix"])
    if (typeof value[key] === "boolean") out[key] = value[key];
  return Object.keys(out).length ? out : undefined;
}
module.exports = { cleanASR };
