const test = require("node:test");
const assert = require("node:assert/strict");
const {
  lane,
  rows,
  snapshot,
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
