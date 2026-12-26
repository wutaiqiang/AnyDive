const test = require("node:test");
const assert = require("node:assert/strict");
const { MotionSession, mapping, sameTarget } = require("../app/game-motion");
const region = { x: -500, y: 100, width: 600, height: 400 };
function fixture(rule = {}) {
  let now = 100;
  const events = [];
  const s = new MotionSession({ now: () => now, emit: (e) => events.push(e) });
  s.configure(
    { action: "drag", trigger: "continuous", mirror: true, ...rule },
    region,
  );
  const frame = (hand = {}, count = 1) => {
    now += 33;
    return s.offer(
      {
        hands: Array.from({ length: count }, () => ({
          x: 0.5,
          y: 0.5,
          confidence: 0.95,
          gesture: "five",
          ...hand,
        })),
      },
      now,
    );
  };
  const ready = () => {
    frame();
    frame();
    frame();
    s.activate();
  };
  return {
    s,
    events,
    frame,
    ready,
    advance: (ms) => (now += ms),
    now: () => now,
  };
}
test("mapping is explicit, keys are allowlisted, and continuous clicking is impossible", () => {
  for (const value of [
    null,
    {},
    { action: "click", trigger: "continuous", mirror: true },
    { action: "key", trigger: "fist", mirror: true, key: "primary+q" },
    { action: "drag", trigger: "unknown", mirror: true },
  ])
    assert.throws(() => mapping(value));
  assert.deepEqual(
    mapping({
      action: "key",
      trigger: "ok",
      mirror: false,
      key: "space",
      private: "discard",
    }),
    { action: "key", trigger: "ok", mirror: false, key: "space" },
  );
});
test("preview produces a bounded virtual cursor and no OS input", () => {
  const f = fixture();
  f.frame({ x: 1, y: 1 });
  assert.deepEqual(f.s.point, { x: 99, y: 499 });
  for (let i = 0; i < 12; i++) f.frame({ x: 0, y: 0 });
  assert.deepEqual(f.s.point, { x: -500, y: 100 });
  assert.deepEqual(f.events, []);
  assert.throws(() => fixture().s.activate());
});
test("mirror selection affects x only and handles a negative-origin display", () => {
  const a = fixture(),
    b = fixture({ mirror: false });
  a.frame({ x: 0.2, y: 0.3 });
  b.frame({ x: 0.2, y: 0.3 });
  assert(a.s.point.x < b.s.point.x);
  assert.equal(a.s.point.y, b.s.point.y);
});
test("continuous sliding moves, presses once, drags, and releases once on lost hand", () => {
  const f = fixture();
  f.ready();
  f.frame();
  f.frame();
  f.frame({ x: 0.6 });
  assert.equal(f.events.filter((e) => e.type === "down").length, 1);
  assert.equal(f.events.at(-1).dragging, true);
  f.frame({}, 0);
  assert.equal(f.s.phase, "paused");
  assert.equal(f.events.at(-1).type, "up");
  f.frame();
  f.s.pause();
  f.s.close();
  assert.equal(f.events.filter((e) => e.type === "up").length, 1);
});
test("move-only never presses even in continuous mode", () => {
  const f = fixture({ action: "move" });
  f.ready();
  for (let i = 0; i < 8; i++) f.frame();
  assert(f.events.every((e) => e.type === "move"));
});
test("discrete click is edge-triggered and must return to neutral before another click", () => {
  const f = fixture({ action: "click", trigger: "ok" });
  f.ready();
  for (let i = 0; i < 8; i++) f.frame({ gesture: "ok" });
  assert.equal(f.events.filter((e) => e.type === "click").length, 1);
  f.frame({ gesture: "five" });
  f.frame({ gesture: "ok" });
  f.frame({ gesture: "ok" });
  assert.equal(f.events.filter((e) => e.type === "click").length, 2);
});
test("keyboard mapping presses one agreed key and never moves the pointer", () => {
  const f = fixture({ action: "key", trigger: "fist", key: "space" });
  f.ready();
  for (let i = 0; i < 5; i++) f.frame({ gesture: "fist" });
  assert.deepEqual(f.events, [{ type: "key", key: "space" }]);
});
test("a gesture held throughout preview cannot implicitly arm a click", () => {
  const f = fixture({ action: "click", trigger: "fist" });
  for (let i = 0; i < 4; i++) f.frame({ gesture: "fist" });
  assert.throws(() => f.s.activate());
  assert.deepEqual(f.events, []);
});
test("independent expiry tick releases a held button without another camera frame", () => {
  const f = fixture();
  f.ready();
  f.frame();
  f.frame();
  f.advance(181);
  f.s.tick();
  assert.equal(f.s.phase, "paused");
  assert.equal(f.s.reason, "stale-frame");
  assert.equal(f.events.at(-1).type, "up");
});
test("old, future and reordered frames never move a live cursor", () => {
  for (const offset of [-300, 10, 0]) {
    const f = fixture();
    f.ready();
    const count = f.events.length;
    f.s.offer({ hands: [{ x: 0.9, y: 0.5, confidence: 1 }] }, f.now() + offset);
    assert.equal(f.events.length, count);
    assert.equal(f.s.phase, "paused");
  }
});
test("multiple hands, invalid coordinates and low confidence fail closed", () => {
  for (const [hand, count] of [
    [{}, 2],
    [{ x: NaN }, 1],
    [{ y: 2 }, 1],
    [{ confidence: 0.2 }, 1],
  ]) {
    const f = fixture();
    f.ready();
    f.frame();
    f.frame();
    f.frame(hand, count);
    assert.equal(f.s.phase, "paused");
    assert.equal(f.events.at(-1).type, "up");
  }
});
test("teleporting to another hand stops rather than slicing across the window", () => {
  const f = fixture();
  f.ready();
  f.frame();
  f.frame();
  f.frame({ x: 0, y: 0 });
  assert.equal(f.s.reason, "hand-jump");
  assert.equal(f.events.at(-1).type, "up");
});
test("reconfiguration releases old input, resets preview and advances revision", () => {
  const f = fixture();
  f.ready();
  f.frame();
  f.frame();
  const revision = f.s.revision;
  f.s.configure(
    { action: "move", trigger: "continuous", mirror: false },
    region,
  );
  assert.equal(f.events.at(-1).type, "up");
  assert.equal(f.s.phase, "preview");
  assert.equal(f.s.revision, revision + 1);
  assert.throws(() => f.s.activate());
});
test("range calibration is bounded, only runs in preview and never emits input", () => {
  const f = fixture();
  f.s.calibrate();
  for (let i = 0; i < 20; i++)
    f.frame({ x: 0.25 + (i % 5) / 10, y: 0.2 + Math.floor(i / 5) / 10 });
  f.advance(2500);
  f.s.tick();
  assert.equal(f.s.phase, "preview");
  assert.equal(f.s.reason, "calibrated");
  assert(f.s.range.width >= 0.2 && f.s.range.width <= 1);
  assert.deepEqual(f.events, []);
  f.ready();
  assert.throws(() => f.s.calibrate());
});
test("an inadequate calibration keeps the previous range", () => {
  const f = fixture(),
    range = { ...f.s.range };
  f.s.calibrate();
  f.frame();
  f.advance(2500);
  f.s.tick();
  assert.equal(f.s.reason, "calibration-small");
  assert.deepEqual(f.s.range, range);
});
test("target binding includes window, content stamp and geometry, not just app PID", () => {
  const a = { pid: 1, id: 2, stamp: "tab", ...region };
  assert(sameTarget(a, { ...a }));
  for (const key of Object.keys(a))
    assert(!sameTarget(a, { ...a, [key]: "changed" }));
});
test("one confirmed rule set supports pointer + distinct right-click and skill gestures, not macros", () => {
  const f = fixture({
    action: "move",
    trigger: "continuous",
    extras: [
      { action: "click", trigger: "ok", button: "right" },
      { action: "key", trigger: "fist", key: "q" },
    ],
  });
  f.ready();
  for (let i = 0; i < 6; i++) f.frame({ gesture: "ok" });
  const clicks = f.events.filter((e) => e.type === "click");
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].button, "right");
  f.frame({ gesture: "five" });
  f.frame({ gesture: "fist" });
  f.frame({ gesture: "fist" });
  f.frame({ gesture: "fist" });
  assert.equal(f.events.filter((e) => e.type === "key").length, 1);
  assert.equal(f.events.find((e) => e.type === "key").key, "q");
  for (const patch of [
    { extras: [{ action: "key", trigger: "continuous", key: "q" }] },
    {
      extras: [
        { action: "click", trigger: "ok" },
        { action: "key", trigger: "ok", key: "w" },
      ],
    },
    { extras: [{ action: "key", trigger: "fist", key: "primary+q" }] },
    { extras: [{ action: "click", trigger: "ok", extras: [] }] },
    { action: "drag", extras: [{ action: "click", trigger: "ok" }] },
  ])
    assert.throws(() =>
      mapping({
        action: "move",
        trigger: "continuous",
        mirror: true,
        ...patch,
      }),
    );
});
test("held key is bounded, does not auto-repeat, releases on neutral or stale frames", () => {
  const f = fixture({
    action: "hold",
    trigger: "fist",
    key: "w",
    durationMs: 100,
  });
  f.ready();
  f.frame({ gesture: "fist" });
  f.frame({ gesture: "fist" });
  assert.equal(f.s.heldKey.key, "w");
  f.advance(101);
  f.s.tick();
  assert.equal(f.s.heldKey, null);
  assert.equal(f.events.at(-1).type, "keyUp");
  f.frame({ gesture: "fist" });
  assert.equal(f.events.filter((e) => e.type === "keyDown").length, 1);
  f.frame({ gesture: "five" });
  f.frame({ gesture: "fist" });
  f.frame({ gesture: "fist" });
  f.frame({ gesture: "five" });
  assert.equal(f.s.heldKey, null);
  assert.equal(f.events.filter((e) => e.type === "keyUp").length, 2);
  for (const durationMs of [undefined, -1, 0, 501, Infinity, NaN])
    assert.throws(() =>
      mapping({
        action: "hold",
        trigger: "fist",
        mirror: true,
        key: "w",
        durationMs,
      }),
    );
});
test("extra held key releases immediately on neutral despite continuous pointer movement", () => {
  const f = fixture({
    action: "move",
    trigger: "continuous",
    extras: [{ action: "hold", trigger: "fist", key: "w", durationMs: 500 }],
  });
  f.ready();
  f.frame({ gesture: "fist" });
  f.frame({ gesture: "fist" });
  assert(f.s.heldKey);
  f.frame({ gesture: "five" });
  assert.equal(f.s.heldKey, null);
  assert(f.events.some((e) => e.type === "keyUp"));
});
test("failed key-down or release retains exact hold ownership until cleanup succeeds", () => {
  const f = fixture({
    action: "hold",
    trigger: "fist",
    key: "w",
    durationMs: 250,
  });
  f.ready();
  const emit = f.s.emit;
  f.s.emit = (e) => {
    if (e.type === "keyDown" || e.type === "keyUp") throw Error("native");
    emit(e);
  };
  f.frame({ gesture: "fist" });
  assert.throws(() => f.frame({ gesture: "fist" }));
  assert(f.s.heldKey);
  assert.throws(() => f.s.pause());
  assert(f.s.heldKey);
  f.s.emit = emit;
  f.s.pause();
  assert.equal(f.s.heldKey, null);
});
