const test = require("node:test"),
  assert = require("node:assert/strict");
const { ScrollFeedback, evidence } = require("../app/pilot/scroll-feedback");
function sample(offset = 0) {
  return Uint8Array.from({ length: 5760 }, (_, i) => {
    const row = Math.floor(i / 96) + offset,
      col = i % 96;
    return (row * 29 + col * 37) % 220;
  });
}
test("content translation proves movement; cursor noise, static page and unrelated motion do not", () => {
  const before = sample(),
    after = sample(5);
  assert.equal(evidence(before, after, { x: 500, y: 800, dy: 380 }), "moved");
  assert.equal(evidence(before, before), "unchanged");
  const cursor = before.slice();
  cursor[48 * 96 + 48] = 255;
  assert.equal(evidence(before, cursor, { x: 500, y: 800 }), "unchanged");
  assert.equal(evidence(before, after, { dy: -380 }), "unknown");
  assert.equal(evidence(null, after), "unknown");
});
test("streaming, varying deltas and pointer moves cannot bypass the two-attempt no-progress fence", () => {
  const guard = new ScrollFeedback();
  guard.observe(sample());
  guard.sent({ dy: 380 }, { x: 500, y: 800 });
  assert.equal(guard.violation().code, "scroll-unobserved");
  guard.observe(sample());
  assert.equal(guard.violation(), null);
  guard.sent({ dy: 260 }, { x: 475, y: 700 });
  guard.observe(sample());
  assert.equal(guard.violation().code, "scroll-no-progress");
  guard.observe(sample(5));
  assert.equal(
    guard.violation().code,
    "scroll-no-progress",
    "later unrelated changes don't clear failed input",
  );
});
test("one observed move satisfies a one-scroll task; native dispatch alone does not", () => {
  const { TaskState } = require("../app/pilot/task-state");
  const t = new TaskState("网页往下滑一点");
  t.observe({ sample: sample() });
  t.scrollSent({ action: "scroll", dy: 380 }, { x: 500, y: 800 });
  assert.equal(
    t.after([{ action: "scroll", dy: 380 }], { completed: 1 }),
    null,
  );
  assert.equal(t.needsScrollVerification(), true);
  assert.deepEqual(t.observe({ sample: sample(5) }), {
    achieved: { kind: "scroll" },
  });
});
