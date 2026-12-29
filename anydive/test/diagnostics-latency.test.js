const test = require("node:test");
const assert = require("node:assert/strict");
const { summarize } = require("../app/diagnostics-latency");
const session = "11111111-1111-1111-1111-111111111111";
function row(event, state, monotonicMs, fields = {}) {
  return {
    session,
    interactionId: 1,
    interactionSource: "text",
    event,
    state,
    monotonicMs,
    ...fields,
  };
}
test("program stages correlate within each interaction, retain failures and never sum stage percentiles", () => {
  const records = [
    row("interaction", "started", 10),
    row("model-request", "started", 11, { traceId: 10 }),
    row("model-request", "failed", 30, { traceId: 10 }),
    row("model-request", "streaming", 80, {
      traceId: 11,
      modelStreamPhase: "text",
    }),
    row("model-request", "completed", 90, { traceId: 11 }),
    row("narration", "started", 85, { audioPhase: "narration" }),
    row("voice-playback", "playing", 110),
    row("effect", undefined, 115, { effectState: "dispatched" }),
    row("interaction", "started", 200, { interactionId: 2 }),
    row("model-request", "cancelled", 300, { interactionId: 2, traceId: 12 }),
  ];
  const g = summarize(records).groups[0];
  assert.equal(g.interactions, 2);
  assert.equal(g.failedRequests, 1);
  assert.equal(g.cancelledRequests, 1);
  assert.deepEqual(g.metrics.submitToPlaybackAck, {
    attempts: 2,
    observed: 1,
    missing: 1,
    beforeStart: 0,
    p50Ms: 100,
    p95Ms: 100,
  });
  assert.equal(g.metrics.narrationToPlaybackAck.p50Ms, 25);
  assert.equal(g.metrics.submitToVerifiedEffect.observed, 0);
  assert.equal(g.metrics.submitToVerifiedEffect.p50Ms, null);
});
test("missing/old clocks stay missing; precomputed tokens are counted rather than clamped to zero", () => {
  const report = summarize([
    row("model-request", "streaming", 80, {
      traceId: 1,
      modelStreamPhase: "text",
    }),
    row("interaction", "started", 100),
    row("voice-playback", "playing", undefined, {
      time: "2026-12-26T00:00:00Z",
    }),
  ]);
  assert.equal(report.missingClockRecords, 1);
  assert.equal(report.groups[0].metrics.submitToModelToken.beforeStart, 1);
  assert.equal(report.groups[0].metrics.submitToModelToken.p50Ms, null);
  assert.equal(report.groups[0].metrics.submitToPlaybackAck.missing, 1);
});
test("settings boundaries, distinct sessions and passive origins cannot be mixed into a flattering average", () => {
  const report = summarize([
    row("interaction", "started", 10, { recordSequence: 1 }),
    row("settings", "saved", 12, {
      interactionId: undefined,
      recordSequence: 2,
    }),
    row("interaction", "started", 20, { interactionId: 2, recordSequence: 3 }),
    row("voice-playback", "playing", 40, {
      interactionId: 2,
      recordSequence: 4,
      relatedInteractionIds: [3],
    }),
    row("system-audio", "completed", 25, {
      interactionId: 3,
      interactionSource: "system",
      recordSequence: 5,
    }),
    row("interaction", "started", 30, {
      session: session.replaceAll("1", "2"),
    }),
  ]);
  assert.equal(report.groups.length, 4);
  const passive = report.groups.find((g) => g.source === "system");
  assert.equal(passive.metrics.submitToPlaybackAck.observed, 0);
  assert(report.groups.some((g) => g.mergedPlaybackAcks === 1));
});
test("metadata-only result deduplicates repeated exports without echoing text/images/keys", () => {
  const event = row("interaction", "started", 10, {
    recordSequence: 1,
    text: "PRIVATE",
    requestBody: "KEY",
    image: "IMAGE",
  });
  const report = summarize([event, event]);
  assert.equal(report.duplicateRecords, 1);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|KEY|IMAGE/);
  assert.match(report.scope, /not acoustic/);
});

test("bytes, legacy stream events and progress cues are not first model content", () => {
  const report = summarize([
    row("interaction", "started", 10),
    row("model-request", "streaming", 20, {
      traceId: 1,
      modelStreamPhase: "bytes",
    }),
    row("model-request", "streaming", 25, { traceId: 1 }),
    row("task-feedback", "started", 30, { taskPhase: "loop" }),
    row("model-request", "streaming", 90, {
      traceId: 1,
      modelStreamPhase: "text",
    }),
  ]);
  assert.equal(report.groups[0].metrics.submitToModelToken.p50Ms, 80);
});
