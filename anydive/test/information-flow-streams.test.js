const test = require("node:test");
const assert = require("node:assert/strict");
const {
  lane,
  rows,
  snapshot,
  requestIntervals,
  concurrencyPeak,
  replayDelay,
  visibleResponses,
  motion,
} = require("../docs/information-flow/review-streams");

test("replay uses recorded order, bounded idle compression and no future response bodies", () => {
  const request = row("model-payload", 100, {
    traceId: 1,
    state: "request",
    recordSequence: 1,
  });
  const response = row("model-payload", 12000, {
    traceId: 1,
    state: "completed",
    recordSequence: 3,
  });
  const intermediate = row("voice-partial", 12000, { recordSequence: 2 });
  const pair = { request, responses: [response] };
  const timeline = rows({
    requests: [pair],
    events: [{ record: intermediate }],
  });
  assert.equal(replayDelay(timeline, 0, 1), 2000);
  assert.equal(replayDelay(timeline, 1, 8), 80);
  assert.equal(replayDelay(timeline, 2), null);
  assert.deepEqual(visibleResponses(pair, timeline, 0), []);
  assert.deepEqual(visibleResponses(pair, timeline, 1), []);
  assert.deepEqual(visibleResponses(pair, timeline, 2), [response]);
  assert.equal(motion(timeline[0]).phase, "request");
  assert.equal(motion(timeline[2]).phase, "receipt");
});

const row = (event, ms, fields = {}) => ({
  event,
  session: "fixture",
  time: new Date(ms).toISOString(),
  ...fields,
});
test("review distinguishes passive eyes, independent verifier, foreground brain and mouth", () => {
  assert.equal(
    lane(
      row("model-payload", 0, {
        interactionSource: "screen",
        requestProfile: "fast",
      }),
    ),
    "screen",
  );
  assert.equal(
    lane(row("model-payload", 0, { interactionSource: "camera" })),
    "camera",
  );
  assert.equal(
    lane(
      row("model-payload", 0, {
        interactionSource: "voice",
        requestProfile: "task",
      }),
    ),
    "brain",
  );
  const verifier = row("model-payload", 0, {
    requestBody: {
      body: {
        messages: [{ role: "system", content: "Read-only arrival check." }],
      },
    },
  });
  assert.equal(lane(verifier), "verify");
  assert.equal(
    lane(row("model-payload", 5, { state: "completed" }), verifier),
    "verify",
  );
  assert.equal(lane(row("voice-playback", 0)), "mouth");
  assert.equal(lane(row("voice-admission", 0, { state: "rejected" })), "ear");
  assert.equal(
    lane(row("model-payload", 0, { requestProfile: "fast" })),
    "unknown",
  );
});
test("historical cursor never borrows future results or treats concurrent POST as one request", () => {
  const request = row("model-payload", 10, {
    state: "request",
    traceId: 1,
    requestProfile: "task",
  });
  const request2 = row("model-payload", 12, {
    state: "request",
    traceId: 2,
    requestProfile: "task",
  });
  const response = row("model-payload", 30, { state: "cancelled", traceId: 1 });
  const data = {
    requests: [
      { request, responses: [response] },
      { request: request2, responses: [] },
    ],
    events: [{ record: row("voice-admission", 5, { state: "valid" }) }],
  };
  const timeline = rows(data);
  const state = (n, id) => snapshot(timeline, n).find((s) => s.id === id);
  assert.equal(state(0, "brain").latest, undefined);
  assert.equal(state(2, "brain").pending.length, 2);
  assert.equal(state(3, "brain").pending.length, 1);
  assert.equal(state(3, "brain").latest.record.state, "cancelled");
  assert.equal(state(3, "camera").latest, undefined);
});
test("no-model cases preserve rejection evidence and an empty brain lane", () => {
  const data = {
    requests: [],
    events: [
      {
        record: row("voice-admission", 5, {
          state: "rejected",
          reason: "voiceprint",
        }),
      },
    ],
  };
  const states = snapshot(rows(data), 0);
  assert.equal(
    states.find((s) => s.id === "ear").latest.record.reason,
    "voiceprint",
  );
  assert.equal(states.find((s) => s.id === "brain").latest, undefined);
});

const pair = (traceId, start, end, fields = {}, state = "completed") => ({
  request: row("model-payload", start, {
    state: "request",
    traceId,
    ...fields,
  }),
  responses:
    end === null
      ? []
      : [
          row("model-payload", end, {
            state,
            traceId,
            ...(fields.session ? { session: fields.session } : {}),
          }),
        ],
});

test("pending eyes and planner persist when another lane records an event", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, 100, { interactionSource: "screen" }),
      pair(2, 20, 80, { requestProfile: "task" }, "cancelled"),
      pair(3, 30, 90, { interactionSource: "camera" }, "failed"),
    ],
    events: [{ record: row("voice-partial", 40) }],
  });
  const peak = concurrencyPeak(timeline);
  assert.equal(peak.at, 30);
  assert.equal(peak.until, 80);
  assert.deepEqual(peak.lanes, ["screen", "brain", "camera"]);
  assert.equal(peak.requests.length, 3);
  const states = snapshot(timeline, peak.position + 1);
  assert.equal(timeline[peak.position + 1].lane, "ear");
  assert.equal(states.flatMap((s) => s.running).length, 3);
  assert.equal(states.filter((s) => s.running.length).length, 3);
  assert.equal(snapshot(timeline, 4).flatMap((s) => s.running).length, 2);
  assert.equal(snapshot(timeline, 5).flatMap((s) => s.running).length, 1);
  assert.equal(snapshot(timeline, 6).flatMap((s) => s.running).length, 0);
});

test("missing or non-terminal receipts never turn into evidence of parallel work", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, null, { interactionSource: "screen" }),
      pair(2, 20, 80, { requestProfile: "task" }),
    ],
    events: [
      { record: row("model-payload", 30, { traceId: 1, state: "headers" }) },
      { record: row("model-payload", 35, { state: "request" }) },
    ],
  });
  const states = snapshot(timeline, 3);
  assert.equal(states.flatMap((s) => s.running).length, 1);
  assert.equal(states.flatMap((s) => s.unpaired).length, 1);
  assert.equal(concurrencyPeak(timeline).requests.length, 1);
  assert.equal(requestIntervals(timeline).length, 2);
  assert.equal(
    states.find((s) => s.id === "screen").pending[0].record.traceId,
    1,
  );
});

test("same trace number in separate sessions cannot close or inflate another session", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, 100, { session: "A", interactionSource: "screen" }),
      pair(1, 20, 30, { session: "B", requestProfile: "task" }),
    ],
  });
  assert.equal(requestIntervals(timeline).length, 2);
  assert.equal(concurrencyPeak(timeline).requests.length, 1);
  const states = snapshot(timeline, 2);
  assert.equal(states.find((s) => s.id === "screen").running.length, 1);
  assert.equal(states.find((s) => s.id === "brain").running.length, 0);
});

test("sequential and zero-duration receipts do not show positive overlap", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, 20, { interactionSource: "screen" }),
      pair(2, 20, 30, { requestProfile: "task" }),
      pair(3, 20, 20, { interactionSource: "camera" }),
    ],
  });
  assert.equal(concurrencyPeak(timeline).requests.length, 1);
  assert.equal(concurrencyPeak([]), null);
});

test("same-lane fanout counts requests separately but not as extra lanes", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, 80, { interactionSource: "screen" }),
      pair(2, 20, 100, { requestProfile: "task" }),
      pair(3, 20, 90, { requestProfile: "task" }),
    ],
  });
  const peak = concurrencyPeak(timeline);
  assert.equal(peak.requests.length, 3);
  assert.deepEqual(peak.lanes, ["screen", "brain"]);
  assert.equal(
    snapshot(timeline, peak.position).flatMap((s) => s.running).length,
    3,
  );
});

test("conflicting starts are shown as unpaired instead of manufactured intervals", () => {
  const timeline = rows({
    requests: [pair(1, 10, 80, { interactionSource: "screen" })],
    events: [
      {
        record: row("model-payload", 15, {
          traceId: 1,
          state: "request",
          interactionSource: "screen",
        }),
      },
    ],
  });
  assert.equal(requestIntervals(timeline)[0].ambiguous, true);
  assert.equal(concurrencyPeak(timeline), null);
  assert.equal(snapshot(timeline, 1).flatMap((s) => s.unpaired).length, 1);
});
