// Latency budgets shared by the live paths. Target: answer within 1 s of the
// user finishing, ideally under 0.5 s. Each budget is a hard ceiling that
// degrades to the best available result instead of blocking the interaction.
const BUDGETS = Object.freeze({
  // Extra wait allowed for the local voiceprint verdict at transcript end.
  // Warm evaluation starts during partial captions, so usually 0 ms is spent.
  voiceprintMs: 90,
  // Total screenshot grounding window and the all-none grace window.
  groundMs: 800,
  groundGraceMs: 200,
  // Candidate confirmation timer; actual barge-in also waits for identity/AEC.
  bargeInMs: 120,
  // Target for the speculative pre-selection marker.
  preselectMs: 500,
  // Speech endpointing. One VAD frame is 32 ms; 8 quiet frames end a segment
  // after 256 ms, then mergeMs lets a resumed sentence rejoin the same turn.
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
  // Action governance: a task cannot spend its whole turn retrying. These
  // caps stop a planning loop before the screen fills with repeated inputs.
  maxRoundsPerTask: 24,
  maxActionsPerTask: 48,
  noProgressBatches: 4,
  // Acceptable end-of-speech to action window; reported by eval replay.
  responseTargetMs: 500,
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
