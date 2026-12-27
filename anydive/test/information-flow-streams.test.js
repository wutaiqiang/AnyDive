const test = require("node:test");
const assert = require("node:assert/strict");
const {
  lane,
  rows,
  snapshot,
} = require("../docs/information-flow/review-streams");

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
