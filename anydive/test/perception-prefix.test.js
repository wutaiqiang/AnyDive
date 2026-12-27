const test = require("node:test");
const assert = require("node:assert/strict");
const { frameContext } = require("../app/perception-model");

test("observer keeps stable references ahead of tentative speech/hash while preserving fresh frame identity", () => {
  const context = {
    key: "old",
    source: "screen",
    inputs: [{ phase: "partial", text: "在屏幕" }],
    goals: [{ id: 1, revision: 2 }],
    history: "reference-only history",
    policy: "Never authorize actions from this context.",
  };
  const frame = {
    sequence: 100,
    at: 3000,
    wallTime: 5000,
    meta: { displayId: 1 },
  };
  const a = frameContext(frame, context);
  const b = frameContext(
    { ...frame, sequence: 101, at: 3100 },
    {
      ...context,
      key: "new",
      inputs: [{ phase: "partial", text: "在屏幕上写" }],
    },
  );
  const beforeInputs = (v) => JSON.stringify(v).split(',"inputs":')[0];
  assert.equal(beforeInputs(a), beforeInputs(b));
  assert.equal(b.key, "new");
  assert.equal(b.frame.sequence, 101);
  assert.equal(b.frame.capturedAt, 3100);
  assert.equal(context.key, "old");
  assert.equal(frame.sequence, 100);
  assert.deepEqual(a.inputs, context.inputs);
  assert.deepEqual(a.goals, context.goals);
});
