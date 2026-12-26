const test = require("node:test"),
  assert = require("node:assert/strict");
const { ScrollFeedback, evidence } = require("../app/pilot/scroll-feedback");
test("navigation cannot certify an earlier scroll or carry its no-progress budget to another page", () => {
  const { TaskState } = require("../app/pilot/task-state");
  const task = new TaskState("网页往下滑一点");
  const page = { url: "https://example.test/list", pid: 1 };
  task.observe({ sample: sample(), page, app: "Safari" });
  task.scrollSent({ action: "scroll", dy: 300 }, { x: 500, y: 800 });
  assert.equal(
    task.observe({
      sample: sample(5),
      page: { ...page, url: "https://example.test/detail" },
      app: "Safari",
    }),
    null,
  );
  assert.equal(task.scrollFeedback.result, "context-changed");
  assert.equal(task.scrollFeedback.misses, 0);
  assert.equal(task.completion(), null);
});
test("an ordinary app switch without any scroll does not fabricate failed scroll feedback", () => {
  const feedback = new ScrollFeedback();
  feedback.observe(sample(), { app: "Safari" });
  feedback.observe(sample(), { app: "Calculator" });
  assert.equal(feedback.result, undefined);
});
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

test("wheel and keyboard fallback share movement evidence and the same two-attempt budget", () => {
  const { TaskState } = require("../app/pilot/task-state");
  const { parse } = require("../app/pilot/dsl");
  const t = new TaskState("网页往下滑一点", { app: "Safari" });
  t.observe({ sample: sample() });
  t.scrollSent({ action: "scroll", dy: 380 }, { x: 500, y: 800 });
  t.observe({ sample: sample() });
  assert.equal(t.scrollFeedback.misses, 1);
  const fallback = parse("focusclick 500,800\npress down\ninspect");
  assert.equal(t.before(fallback, { app: "Safari", platform: "darwin" }), null);
  t.scrollSent(fallback[1], { x: 500, y: 800 });
  assert.equal(t.scrollViolation(fallback[1]).code, "scroll-unobserved");
  t.after(fallback, { completed: 3 });
  t.observe({ sample: sample() });
  assert.equal(t.scrollFeedback.misses, 2);
  assert.equal(t.before(parse("press down")).code, "scroll-no-progress");
  assert.equal(
    t.scrollViolation({ action: "scroll", dy: 200 }).code,
    "scroll-no-progress",
  );
  assert.equal(t.completion(), null);
});

test("keyboard scroll needs actual translation; unrelated arrow navigation does not open scroll feedback", () => {
  const { TaskState } = require("../app/pilot/task-state");
  const key = { action: "press", text: "down" };
  const t = new TaskState("网页往下滑一点");
  t.observe({ sample: sample() });
  t.scrollSent(key, { x: 500, y: 800 });
  assert.equal(t.after([key], { completed: 1 }), null);
  assert.deepEqual(t.observe({ sample: sample(5) }), {
    achieved: { kind: "scroll" },
  });
  const menu = new TaskState("选择菜单的下一项");
  menu.scrollSent(key, { x: 500, y: 800 });
  assert.equal(menu.scrollFeedback.pending, undefined);
});

test("a failed wheel cannot consume the remaining budget by changing pixels/delta instead of method", () => {
  const { TaskState } = require("../app/pilot/task-state");
  const t = new TaskState("网页往下滑一点");
  t.observe({ sample: sample() });
  t.scrollSent({ action: "scroll", dy: 380 }, { x: 500, y: 800 });
  t.observe({ sample: sample() });
  assert.equal(t.scrollFeedback.lastInput, "wheel");
  assert.equal(
    t.scrollViolation({ action: "scroll", dy: 200, x: 450, y: 600 }).code,
    "scroll-change-method",
  );
  assert.equal(t.scrollViolation({ action: "press", text: "down" }), null);
  t.scrollSent({ action: "press", text: "down" }, { x: 500, y: 800 });
  t.observe({ sample: sample(5) });
  assert.equal(t.scrollFeedback.lastInput, "keyboard");
  assert.equal(t.scrollFeedback.result, "moved");
});
