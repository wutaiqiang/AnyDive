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
  let now = 0;
  const guard = new ScrollFeedback({ clock: () => now });
  guard.observe(sample());
  guard.sent({ dy: 380 }, { x: 500, y: 800 });
  assert.equal(guard.violation().code, "scroll-unobserved");
  now += 480;
  guard.observe(sample());
  assert.equal(guard.violation(), null);
  guard.sent({ dy: 260 }, { x: 475, y: 700 });
  now += 480;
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
  let now = 0;
  const t = new TaskState("网页往下滑一点", {
    app: "Safari",
    clock: () => now,
  });
  t.observe({ sample: sample() });
  t.scrollSent({ action: "scroll", dy: 380 }, { x: 500, y: 800 });
  now += 480;
  t.observe({ sample: sample() });
  assert.equal(t.scrollFeedback.misses, 1);
  const fallback = parse("focusclick 500,800\npress down\ninspect");
  assert.equal(t.before(fallback, { app: "Safari", platform: "darwin" }), null);
  t.scrollSent(fallback[1], { x: 500, y: 800 });
  assert.equal(t.scrollViolation(fallback[1]).code, "scroll-unobserved");
  t.after(fallback, { completed: 3 });
  now += 480;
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
  let now = 0;
  const t = new TaskState("网页往下滑一点", { clock: () => now });
  t.observe({ sample: sample() });
  t.scrollSent({ action: "scroll", dy: 380 }, { x: 500, y: 800 });
  now += 480;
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

test("an early unchanged frame is pending, delayed movement wins without an extra input", () => {
  let now = 0;
  const guard = new ScrollFeedback({ clock: () => now });
  guard.observe(sample());
  guard.sent({ dy: 300 }, { x: 500, y: 800 });
  now = 132; // Brazil trace's first verdict was about 132 ms after dispatch.
  assert.equal(guard.observe(sample(), { frameTime: now }), "pending");
  assert.equal(guard.misses, 0);
  assert.equal(guard.violation().code, "scroll-unobserved");
  now = 285;
  assert.equal(guard.observe(sample(5), { frameTime: now }), "moved");
  assert.equal(guard.observations, 2);
  assert.equal(guard.misses, 0);
  assert.equal(guard.pending, null);
  assert.equal(guard.nextObservationDelay(), 0);
});

test("one failed dispatch counts once after settlement, not once per capture; stale frames cannot prove movement", () => {
  let now = 1000;
  const guard = new ScrollFeedback({ clock: () => now });
  guard.observe(sample());
  guard.sent({ dy: 300 }, { x: 500, y: 800 });
  for (now of [1040, 1132, 1270, 1400]) {
    assert.equal(guard.observe(sample(), { frameTime: now }), "pending");
    assert.equal(guard.misses, 0);
  }
  now = 1480;
  assert.equal(guard.observe(sample(), { frameTime: now }), "unchanged");
  assert.equal(guard.misses, 1);
  guard.observe(sample(5), { frameTime: 1500 });
  assert.equal(guard.misses, 1);
  now = 2000;
  guard.sent({ dy: 300 }, { x: 500, y: 800 });
  now = 2020;
  assert.equal(guard.observe(sample(10), { frameTime: 1999 }), "pending");
  now = 2480;
  assert.equal(guard.observe(sample(10), { frameTime: 1999 }), "unknown");
  assert.equal(guard.misses, 1);
  assert.equal(guard.uncertain, 1);
  assert.equal(guard.violation().code, "scroll-no-progress");
  assert.equal(guard.observations, 0);
});

test("navigation, foreground and display changes during settlement retire old evidence and its budget", () => {
  for (const changed of [
    { page: { url: "https://example.test/detail", pid: 1 } },
    { identity: { pid: 2 } },
    { display: 2 },
    { app: "Mail" },
  ]) {
    let now = 0;
    const context = {
      app: "Safari",
      identity: { pid: 1 },
      display: 1,
      page: { url: "https://example.test/list", pid: 1 },
    };
    const guard = new ScrollFeedback({ clock: () => now });
    guard.observe(sample(), context);
    guard.sent({ dy: 300 }, { x: 500, y: 800 });
    now = 132;
    guard.observe(sample(), { ...context, frameTime: now });
    now = 285;
    assert.equal(
      guard.observe(sample(5), { ...context, ...changed, frameTime: now }),
      "context-changed",
    );
    assert.equal(guard.pending, null);
    assert.equal(guard.misses, 0);
  }
});

test("textured document can move beside fixed chrome; a localized video/hover patch cannot certify scrolling", () => {
  let seed = 12345;
  const before = Uint8Array.from({ length: 5760 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  });
  const shift = (area, delta) => {
    const after = before.slice();
    for (let y = area[1]; y < area[3]; y++)
      for (let x = area[0]; x < area[2]; x++)
        after[y * 96 + x] = before[(y + delta) * 96 + x];
    return after;
  };
  // Fixed 20%-height chrome + side panels stay unchanged; only article moves.
  assert.equal(
    evidence(before, shift([22, 12, 56, 52], 3), { dy: 300 }),
    "moved",
  );
  assert.equal(
    evidence(before, shift([22, 12, 56, 52], -3), { dy: 300 }),
    "unknown",
  );
  assert.notEqual(
    evidence(before, shift([40, 26, 53, 35], 3), { dy: 300 }),
    "moved",
  );
});

test("independent scroll review is once per ambiguous dispatch and cannot repair a different page/attempt", () => {
  let now = 0;
  const guard = new ScrollFeedback({ clock: () => now });
  const page = { url: "https://example.test/list", pid: 1 };
  guard.observe(sample(), { page, image: "before" });
  guard.sent({ dy: 450 }, { x: 300, y: 480 });
  now = 500;
  guard.observe(new Uint8Array(5760).fill(127), { page, image: "after" });
  assert.equal(guard.result, "unknown");
  const proof = guard.reviewCandidate();
  assert.equal(proof.image, "before");
  assert.equal(proof.dy, 450);
  assert.equal(guard.reviewCandidate(), null);
  assert.equal(guard.reviewed(proof, "uncertain"), false);
  assert.equal(guard.misses, 0);
  assert.equal(guard.uncertain, 1);
  assert.equal(guard.reviewed(proof, "moved"), true);
  assert.equal(guard.misses, 0);
  guard.observe(sample(), {
    page: { ...page, url: "https://example.test/detail" },
    image: "new page",
  });
  assert.equal(guard.result, "context-changed");
  assert.equal(guard.reviewed(proof, "moved"), false);
  guard.sent({ dy: 300 }, { x: 300, y: 480 });
  assert.equal(guard.reviewed(proof, "moved"), false);
});

test("empty clipped tiles are not zero-error motion evidence", () => {
  const before = sample();
  let seed = 7;
  const after = Uint8Array.from({ length: 5760 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  });
  // A small patch correlates with content formerly well below the viewport.
  // At displacement 24 the top tiles have ZERO compared pixels; these must
  // not join the partial middle tile to claim two-row scroll consensus.
  for (let y = 7; y < 14; y++)
    for (let x = 23; x < 73; x++) after[y * 96 + x] = before[(y + 24) * 96 + x];
  assert.notEqual(
    evidence(before, after, { x: 500, y: 800, dy: 300 }),
    "moved",
  );
});

test("static-looking frames also get semantic review; uncertainty is bounded but not counted as confirmed failure", () => {
  let now = 0;
  const feedback = new ScrollFeedback({ clock: () => now, settleMs: 10 });
  feedback.observe(sample(), { image: "before", frameTime: now });
  feedback.sent({ dy: 350 }, { x: 500, y: 500 });
  now = 20;
  feedback.observe(sample(), { image: "after", frameTime: now });
  assert.equal(feedback.result, "unchanged");
  const attempt = feedback.reviewCandidate();
  assert(attempt);
  assert.equal(feedback.reviewed(attempt, "uncertain"), false);
  assert.equal(feedback.result, "unknown");
  assert.equal(feedback.misses, 0);
  assert.equal(feedback.uncertain, 1);
  feedback.sent({ dy: 350, keyboard: true }, { x: 500, y: 500 });
  now = 40;
  feedback.observe(sample(), { image: "after2", frameTime: now });
  feedback.reviewed(feedback.reviewCandidate(), "uncertain");
  assert.equal(feedback.misses, 0);
  assert.equal(feedback.uncertain, 2);
  assert.equal(feedback.violation({ dy: 350 }).code, "scroll-no-progress");
});

test("unknown wheel feedback also fences a keyboard fallback in a general seek task", () => {
  const { TaskState } = require("../app/pilot/task-state");
  let now = 0;
  const state = new TaskState("滑到论文的实验部分", { clock: () => now });
  state.observe({ sample: sample() });
  state.scrollSent({ action: "scroll", dy: 350 }, { x: 500, y: 600 });
  now = 480;
  state.observe({ sample: new Uint8Array(5760) });
  assert.equal(state.scrollFeedback.result, "unknown");
  assert.equal(state.scrollFeedback.uncertain, 1);
  assert.equal(state.scrollViolation({ action: "press", text: "down" }), null);
  state.scrollSent({ action: "press", text: "down" }, { x: 500, y: 600 });
  assert.equal(state.scrollFeedback.pending.dy, 50);
  now = 1000;
  state.observe({ sample: new Uint8Array(5760) });
  assert.equal(
    state.scrollViolation({ action: "press", text: "down" }).code,
    "scroll-no-progress",
  );
});
