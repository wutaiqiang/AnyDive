// VAD onset is only permission to collect audio, not to interrupt or act.
// Share the threshold across local/cloud adapters. Keep endpoint hysteresis
// and protected playback thresholds separate from speaker identity.
const SILENCE_THRESHOLD = 0.35;
function speechThreshold(callbacks) {
  const value = Number(callbacks.speechThreshold?.());
  return Number.isFinite(value) ? Math.max(0.4, Math.min(0.8, value)) : 0.5;
}
module.exports = { speechThreshold, SILENCE_THRESHOLD };
