const test = require("node:test");
const assert = require("node:assert/strict");
const { bind } = require("../app/window-resize");
function fixture(axes = "xy") {
  const updates = [],
    finishes = [],
    handlers = {};
  let resets = 0;
  const element = {
    setPointerCapture() {},
    ownerDocument: {
      defaultView: { addEventListener: (name, cb) => (handlers[name] = cb) },
    },
  };
  bind(element, {
    axes,
    size: () => ({ mode: "call", width: 700, height: 500 }),
    resize: (s) => updates.push(s),
    end: (s) => finishes.push(s),
    reset: () => resets++,
  });
  const event = {
    button: 0,
    pointerId: 1,
    screenX: 300,
    screenY: 200,
    preventDefault() {},
  };
  return { element, event, updates, finishes, handlers, resets: () => resets };
}
test("horizontal-only shrink is not swallowed by an unchanged vertical coordinate", () => {
  const f = fixture();
  f.element.onpointerdown(f.event);
  f.element.onpointermove({ ...f.event, screenX: 250 });
  assert.deepEqual(f.updates.at(-1), { mode: "call", width: 600, height: 500 });
  f.element.onpointermove({ ...f.event, screenX: 350 });
  assert.equal(f.updates.at(-1).width, 800);
});
test("vertical-only resizing works in both directions without changing width", () => {
  const f = fixture("y");
  f.element.onpointerdown(f.event);
  f.element.onpointermove({ ...f.event, screenY: 140 });
  assert.deepEqual(f.updates.at(-1), {
    mode: "call",
    width: undefined,
    height: 440,
  });
  f.element.onpointermove({ ...f.event, screenY: 260 });
  assert.equal(f.updates.at(-1).height, 560);
});
test("right-edge dragging does not freeze auto height", () => {
  const f = fixture("x");
  f.element.onpointerdown(f.event);
  f.element.onpointermove({ ...f.event, screenX: 250, screenY: 900 });
  assert.equal(f.updates.at(-1).height, undefined);
});
test("capture loss, cancellation and blur finish once and fence late pointer events", () => {
  for (const kind of ["pointercancel", "lostpointercapture", "blur"]) {
    const f = fixture();
    f.element.onpointerdown(f.event);
    f.element.onpointermove({ ...f.event, pointerId: 99, screenX: 500 });
    assert.equal(f.updates.length, 0);
    if (kind === "blur") f.handlers.blur({ type: kind });
    else f.element["on" + kind]({ ...f.event, type: kind });
    f.element.onpointerup({ ...f.event, type: "pointerup" });
    f.element.onpointermove({ ...f.event, screenX: 600 });
    assert.equal(f.finishes.length, 1);
    assert.equal(f.updates.length, 0);
  }
});
test("keyboard uses actual footprint, all four directions, and explicit reset", () => {
  const f = fixture();
  for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"])
    f.element.onkeydown({ key, preventDefault() {} });
  assert.deepEqual(
    f.updates.map(({ width, height }) => [width, height]),
    [
      [660, undefined],
      [740, undefined],
      [undefined, 460],
      [undefined, 540],
    ],
  );
  f.element.onkeydown({ key: "Home", preventDefault() {} });
  f.element.ondblclick({ preventDefault() {} });
  assert.equal(f.resets(), 2);
});
