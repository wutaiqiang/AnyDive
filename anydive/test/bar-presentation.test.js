const test = require("node:test");
const { geometry: orb } = require("../app/orb-composer");
const assert = require("node:assert/strict");
const { BarPresentation } = require("../app/bar-presentation");
const { BarBounds } = require("../app/bar-bounds");
const { Visibility } = require("../app/visibility");
const WindowDrag = require("../app/window-drag");
function fixture(inputVisible = () => true) {
  let bounds = { x: 150, y: 40, width: 478, height: 600 },
    pointer = { x: 170, y: 50 },
    visible = true;
  const calls = [];
  const window = {
    isDestroyed: () => false,
    isVisible: () => visible,
    isFocused: () => false,
    getBounds: () => ({ ...bounds }),
    setBounds: (b) => {
      bounds = b;
    },
    setIgnoreMouseEvents: (...args) => calls.push(["ignore", ...args]),
    hide: () => {
      visible = false;
    },
    showInactive: () => {
      visible = true;
    },
  };
  const p = new BarPresentation({
    window,
    layout: new BarBounds(),
    area: () => ({ x: -1000, y: 20, width: 2000, height: 850 }),
    cursor: () => pointer,
    notify: (b) => calls.push(["immersive", b]),
    release: () => calls.push(["release"]),
    inputVisible,
  });
  p.resize(600, false, "mac", 478);
  return {
    p,
    window,
    calls,
    pointer: (p) => {
      pointer = p;
    },
  };
}
test("automatic collapse changes the native footprint; stale resize cannot reopen it", () => {
  const f = fixture();
  f.p.setImmersive(true);
  assert.equal(f.window.getBounds().width, orb.width);
  assert.equal(f.window.getBounds().height, 124);
  f.p.resize(601, false, "mac", 478);
  assert.equal(f.window.getBounds().width, orb.width);
  f.p.resize(64, false, "orb", 478);
  f.p.setImmersive(false);
  assert.equal(f.window.getBounds().width, 478);
  assert.equal(f.window.getBounds().height, 601);
  assert.equal(f.calls.filter((c) => c[0] === "release").length, 1);
});
test("settings always expand and veto automatic folding", () => {
  const f = fixture();
  f.p.setImmersive(true);
  f.p.resize(1400, true, "mac", 800);
  assert.equal(f.p.immersive, false);
  assert.equal(f.window.getBounds().width, 480);
  assert.equal(f.window.getBounds().height, 670);
  assert.equal(f.p.setImmersive(true), false);
});
test("native cursor drag moves settings across negative coordinates and survives resize", () => {
  const f = fixture();
  f.p.resize(600, true, "mac");
  const before = f.window.getBounds();
  f.p.move("start");
  f.pointer({ x: -200, y: 200 });
  f.p.move("move");
  f.p.move("end");
  const after = f.window.getBounds();
  assert.equal(after.x, before.x - 370);
  assert.equal(after.y, before.y + 150);
  f.p.resize(600, true, "mac");
  assert.deepEqual(f.window.getBounds(), after);
  f.p.move("start");
  f.pointer({ x: 99999, y: 99999 });
  f.p.move("move");
  f.p.move("end");
  assert.deepEqual(f.window.getBounds(), {
    x: 520,
    y: 270,
    width: 480,
    height: 600,
  });
});
test("transparent orb corners ignore clicks; expansion always restores mouse input", () => {
  const f = fixture();
  f.p.setImmersive(true);
  let b = f.window.getBounds();
  f.pointer({ x: b.x + 2, y: b.y + 2 });
  f.p.hitTest();
  assert.equal(f.calls.at(-1)[1], true);
  f.pointer({ x: b.x + b.width / 2, y: b.y + 42 });
  f.p.hitTest();
  assert.equal(f.calls.at(-1)[1], false);
  f.p.setImmersive(false);
  assert.deepEqual(
    f.calls.findLast((c) => c[0] === "ignore"),
    ["ignore", false],
  );
});
test("voice mode releases the hidden input hit region without moving the orb or stealing focus", () => {
  let voice = false;
  const f = fixture(() => !voice);
  f.p.setImmersive(true);
  const bounds = f.window.getBounds();
  f.pointer({ x: bounds.x + 20, y: bounds.y + 90 });
  f.p.hitTest();
  assert.equal(f.calls.at(-1)[1], false, "text field initially accepts clicks");
  voice = true;
  f.p.hitTest();
  assert.equal(
    f.calls.at(-1)[1],
    true,
    "hidden text field passes clicks through",
  );
  assert.deepEqual(f.window.getBounds(), bounds);
  f.pointer({ x: bounds.x + bounds.width / 2, y: bounds.y + 42 });
  f.p.hitTest();
  assert.equal(f.calls.at(-1)[1], false, "orb itself remains clickable");
  voice = false;
  f.pointer({ x: bounds.x + 20, y: bounds.y + 90 });
  f.p.hitTest();
  assert.equal(f.calls.at(-1)[1], false);
  assert.deepEqual(f.window.getBounds(), bounds);
});
test("an orb overlapping the click target parks and restores only its small footprint", () => {
  const f = fixture();
  f.p.setImmersive(true);
  const v = new Visibility(f.window);
  const b = f.window.getBounds();
  assert.equal(v.park({ x: b.x - 1, y: b.y - 1 }), false);
  assert.equal(v.park({ x: b.x + b.width / 2, y: b.y + 42 }), true);
  v.restore();
  assert.equal(f.window.isVisible(), true);
  assert.equal(f.window.getBounds().width, orb.width);
  assert.equal(f.p.immersive, true);
});
test("orb click callback fires, dragging does not, and keyboard activation still works", () => {
  const element = { setPointerCapture() {} },
    sent = [];
  let clicks = 0;
  WindowDrag.bind(
    element,
    (p) => sent.push(p),
    () => clicks++,
  );
  const event = {
    pointerId: 1,
    button: 0,
    screenX: 20,
    screenY: 20,
    preventDefault() {},
  };
  element.onpointerdown(event);
  element.onpointerup({ ...event, type: "pointerup" });
  element.onclick({ detail: 1 });
  assert.equal(clicks, 1);
  element.onpointerdown(event);
  element.onpointermove({ ...event, screenX: 30 });
  element.onpointerup({ ...event, type: "pointerup" });
  element.onclick({ detail: 1 });
  assert.equal(clicks, 1);
  element.onclick({ detail: 0 });
  assert.equal(clicks, 2);
  assert.deepEqual(sent, ["start", "end", "start", "move", "end"]);
});

test("a drag surface ignores the controls inside it", () => {
  const element = { setPointerCapture() {} },
    sent = [];
  WindowDrag.bind(element, (phase) => sent.push(phase), undefined, {
    ignore: "button, input",
  });
  const base = {
    pointerId: 2,
    button: 0,
    screenX: 10,
    screenY: 10,
    preventDefault() {},
  };
  element.onpointerdown({
    ...base,
    target: { closest: (selector) => (selector.includes("input") ? {} : null) },
  });
  assert.deepEqual(sent, []);
  element.onpointerdown({ ...base, target: { closest: () => null } });
  assert.deepEqual(sent, ["start"]);
});

test("actual call grip/video bindings move the native panel without stealing controls or changing call size", () => {
  const fs = require("node:fs"),
    vm = require("node:vm");
  const code = fs.readFileSync(require.resolve("../app/bar"), "utf8");
  const css = fs.readFileSync(require.resolve("../app/style.css"), "utf8");
  assert.match(
    css,
    /html\.inCall:not\(\.immersive\) main > #windowHandle\s*\{\s*display: flex;/,
  );
  const start = code.indexOf('WindowDrag.bind($("windowHandle")');
  const end = code.indexOf('window.addEventListener("mousemove"', start);
  const elements = new Map();
  const f = fixture();
  f.p.resize(420, false, "call", 600);
  const before = f.window.getBounds();
  vm.runInNewContext(code.slice(start, end), {
    WindowDrag,
    $: (id) => {
      if (!elements.has(id)) elements.set(id, { setPointerCapture() {} });
      return elements.get(id);
    },
    anydive: {
      send: (event, phase) => {
        assert.equal(event, "barDrag");
        f.p.move(phase);
      },
    },
  });
  for (const id of ["windowHandle", "callStage"]) {
    const element = elements.get(id);
    const event = {
      button: 0,
      pointerId: 1,
      screenX: 170,
      screenY: 50,
      preventDefault() {},
      target: { closest: () => null },
    };
    f.pointer({ x: 170, y: 50 });
    element.onpointerdown(event);
    f.pointer({ x: 190, y: 70 });
    element.onpointermove({ ...event, screenX: 190, screenY: 70 });
    element.onpointerup({ ...event, type: "pointerup" });
  }
  const after = f.window.getBounds();
  assert.equal(after.x, before.x + 40);
  assert.equal(after.y, before.y + 40);
  assert.equal(after.width, before.width);
  assert.equal(after.height, before.height);
  elements
    .get("callStage")
    .onpointerdown({ button: 0, target: { closest: () => ({}) } });
  assert.equal(
    f.p.drag,
    null,
    "buttons/resize/input do not start a window drag",
  );
});

test("pin keeps the idle input panel expanded but never blocks action avoidance", () => {
  const f = fixture();
  f.p.setImmersive(true);
  f.p.setPinned(true);
  assert.equal(f.p.immersive, false);
  assert.equal(f.p.autoImmerse(), false);
  const bounds = f.window.getBounds();
  const v = new Visibility(f.window);
  assert.equal(v.park(), true, "screen capture still hides a pinned panel");
  assert.equal(f.window.isVisible(), false);
  v.restore();
  assert.equal(f.window.isVisible(), true);
  assert.deepEqual(f.window.getBounds(), bounds);
  assert.equal(f.p.pinned, true);
  assert.equal(v.park({ x: bounds.x + 10, y: bounds.y + 10 }), true);
  v.restore();
  assert.equal(
    f.p.setImmersive(true),
    true,
    "manual collapse still works while pinned",
  );
  f.p.setPinned(false);
  f.p.setImmersive(false);
  assert.equal(f.p.autoImmerse(), true);
});

test("pinned text keeps a click-through execution orb and restores the chosen idle footprint", () => {
  for (const collapsed of [false, true]) {
    const f = fixture();
    const v = new Visibility(f.window);
    f.p.setPinned(true);
    if (collapsed) f.p.setImmersive(true);
    const before = f.window.getBounds();
    assert.equal(f.p.prepareInput(v, { input: true }), true);
    assert.equal(f.window.isVisible(), true);
    assert.equal(f.p.immersive, true);
    assert.equal(f.window.getBounds().width, orb.width);
    assert.deepEqual(f.calls.at(-1), ["ignore", true, { forward: true }]);
    assert.equal(
      f.p.prepareInput(v, { input: true }),
      false,
      "no mid-batch restore",
    );
    f.p.completeInput(v);
    assert.equal(f.p.immersive, true, "model wait retains the small entry");
    f.p.finishInput();
    v.restore();
    assert.equal(f.window.isVisible(), true);
    assert.deepEqual(f.window.getBounds(), before);
    assert.equal(f.p.pinned, true);
  }
});
test("passive observations do not hide; voice execution restores only the orb", () => {
  const f = fixture(),
    v = new Visibility(f.window);
  for (const call of [true, false]) {
    assert.equal(f.p.prepareInput(v, { call, input: false }), false);
    assert.equal(f.window.isVisible(), true);
  }
  f.p.setPinned(true);
  assert.equal(f.p.prepareInput(v, { voice: true }), true);
  assert.equal(f.window.isVisible(), true);
  f.p.finishInput();
  v.restore();
  assert.equal(f.p.immersive, true);
  assert.equal(f.window.getBounds().width, orb.width);
});
test("camera layout survives input avoidance and focused text yields only for committed input", () => {
  const f = fixture(),
    v = new Visibility(f.window, () => true);
  const before = f.window.getBounds();
  assert.equal(v.park(), false, "observation does not hide a focused editor");
  assert.equal(f.p.prepareInput(v, { call: true }), true);
  assert.equal(f.window.isVisible(), true);
  assert.equal(f.p.immersive, true);
  f.p.finishInput();
  v.restore();
  assert.equal(f.p.immersive, false);
  assert.deepEqual(f.window.getBounds(), before);
});

test("input cleanup makes the orb interactive without expanding or stealing focus", () => {
  const f = fixture(),
    v = new Visibility(f.window);
  f.p.setPinned(true);
  f.p.prepareInput(v);
  const b = f.window.getBounds();
  f.pointer({ x: b.x + b.width / 2, y: b.y + 42 });
  f.p.hitTest();
  assert.equal(f.calls.at(-1)[1], true, "native input passes through logo");
  f.p.completeInput(v, { releasePending: true });
  assert.equal(
    f.calls.at(-1)[1],
    true,
    "stuck native key does not activate UI",
  );
  f.p.completeInput(v);
  assert.equal(
    f.calls.at(-1)[1],
    false,
    "entry is clickable while model thinks",
  );
  assert.equal(f.p.immersive, true);
  f.p.prepareInput(v);
  assert.equal(f.calls.at(-1)[1], true, "next action yields again");
  f.p.finishInput();
  assert.equal(f.p.immersive, false);
});

test("input recovery revives only parked UI and an explicit collapse overrides pin restoration", () => {
  const f = fixture(),
    v = new Visibility(f.window);
  f.p.setPinned(true);
  v.park();
  assert.equal(f.window.isVisible(), false);
  f.p.prepareInput(v);
  assert.equal(f.window.isVisible(), true);
  assert.equal(v.parked, false);
  f.p.completeInput(v);
  f.p.setImmersive(true);
  f.p.finishInput();
  assert.equal(f.p.immersive, true, "manual collapse wins");
  f.window.hide();
  f.p.prepareInput(v);
  f.p.completeInput(v);
  f.p.finishInput();
  assert.equal(f.window.isVisible(), false, "manual hide is never resurrected");
});

test("the execution orb waits for concurrent fallback screenshots before becoming visible", () => {
  const f = fixture(),
    v = new Visibility(f.window);
  const first = v.holdSnapshot(),
    second = v.holdSnapshot();
  f.p.prepareInput(v);
  assert.equal(f.window.isVisible(), false, "orb cannot contaminate snapshot");
  assert.equal(first(), false);
  f.p.completeInput(v);
  assert.equal(f.window.isVisible(), false);
  assert.equal(second(), true);
  f.p.completeInput(v);
  assert.equal(f.window.isVisible(), true);
  assert.equal(f.p.immersive, true);
});

test("explicit expansion during native input cannot intercept its pointer and is kept after cleanup", () => {
  const f = fixture(),
    v = new Visibility(f.window);
  f.p.prepareInput(v);
  f.p.setImmersive(false);
  assert.equal(f.calls.at(-1)[1], true);
  f.p.completeInput(v);
  assert.equal(f.calls.at(-1)[1], false);
  f.p.finishInput();
  assert.equal(f.p.immersive, false);
});

test("a pending question opens clickable choices from the orb without focus; answering restores the prior footprint", () => {
  const f = fixture();
  f.p.setImmersive(true);
  const orbBounds = f.window.getBounds();
  f.p.avoidance = { active: true, resume: true };
  f.window.focus = () =>
    assert.fail("Question must not steal application focus");
  f.p.showQuestion();
  assert.equal(f.p.immersive, false);
  assert.equal(f.calls.findLast((c) => c[0] === "ignore")[1], false);
  assert.equal(f.p.autoImmerse(), false);
  f.p.setImmersive(true, true);
  assert.equal(f.p.immersive, false);
  f.p.hideQuestion();
  assert.equal(f.p.immersive, true);
  assert.deepEqual(f.window.getBounds(), orbBounds);
});
test("an explicit pin/expand during a question overrides automatic restoration", () => {
  const f = fixture();
  f.p.setImmersive(true);
  f.p.showQuestion();
  f.p.setPinned(true);
  f.p.hideQuestion();
  assert.equal(f.p.immersive, false);
});
