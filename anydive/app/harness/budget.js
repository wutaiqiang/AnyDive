// Latency budgets shared by the live paths. Target: first useful response
// within 200 ms of the user finishing, not a spinner/filler acknowledgement.
// This is an acceptance target, NOT a measured latency or task timeout.
// Grounding has a soft target and a separate bounded cold/provider deadline.
const BUDGETS = Object.freeze({
  // Extra wait allowed for the local voiceprint verdict at transcript end.
  // Warm evaluation starts during partial captions, so usually 0 ms is spent.
  voiceprintMs: 90,
  // Soft grounding target; no-answer requests may continue to the hard bound
  // on the SAME frame. A timeout is not a negative vision vote.
  groundMs: 800,
  groundHardMs: 4500,
  groundGraceMs: 200,
  // Candidate confirmation timer; actual barge-in also waits for identity/AEC.
  bargeInMs: 120,
  // Target for the speculative pre-selection marker.
  preselectMs: 500,
  // Speech endpointing. One VAD frame is 32 ms; 8 quiet frames end a segment
  // after 256 ms, NOT the whole instruction. turn-endpoint.js additionally
  // keeps the total-silence continuation window; mergeMs is only a minimum.
  // These are endpoint/merge settings, not measured end-to-end latency.
  endpointFrames: 8,
  // Continuous media (a video playing through the speakers) keeps the VAD
  // active, so the quiet-frame endpoint never fires. Close the segment after
  // this window while media is playing, and after a longer fallback window
  // when media detection is unavailable.
  mediaPartFrames: 78,
  continuousPartFrames: 625,
  settleMs: 240,
  settleQuestionMs: 450,
  mergeMs: 120,
  partialSpeculateMs: 200,
  // Action governance: bounded bursts without independently verified progress.
  // A verified step renews the burst, not the token budget or repeat guards;
  // a progressing long task is not capped merely because it has many steps.
  maxRoundsPerTask: 24,
  maxActionsPerTask: 48,
  noProgressBatches: 4,
  // Report misses honestly. Do not shorten natural-pause protection merely
  // to make this value achievable; endpointing alone currently exceeds it.
  responseTargetMs: 200,
  responseLimitMs: 1000,
});

function withBudget(promise, ms, fallback = null) {
  const limit = Number(ms);
  if (!Number.isFinite(limit) || limit < 0) return Promise.resolve(promise);
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve(typeof fallback === "function" ? fallback() : fallback);
    }, limit);
    timer.unref?.();
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() =>
    clearTimeout(timer),
  );
}

module.exports = { BUDGETS, withBudget };
