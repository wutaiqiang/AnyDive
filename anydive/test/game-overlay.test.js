const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { GameOverlayWindow } = require("../app/game-overlay-window");
function fixture() {
  const selections = [],
    calls = [];
  let failed = 0;
  class Window extends EventEmitter {
    constructor() {
      super();
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.send = (...args) => calls.push(["scene", ...args]);
    }
    isDestroyed() {
      return !!this.destroyed;
    }
    setContentProtection(v) {
      calls.push(["protected", v]);
    }
    setIgnoreMouseEvents(v) {
      calls.push(["ignore", v]);
    }
    setFocusable(v) {
      calls.push(["focusable", v]);
    }
    show() {
      calls.push(["show"]);
    }
    showInactive() {
      calls.push(["inactive"]);
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  }
  const overlay = new GameOverlayWindow({
    createWindow: () => new Window(),
    onSelect: (...args) => selections.push(args),
    onFailure: () => failed++,
    label: "Select region",
  });
  const target = { x: -600, y: 50, width: 500, height: 400 };
  overlay.choose(target, 3);
  const win = overlay.window;
  win.webContents.emit("did-finish-load");
  const event = {
    sender: win.webContents,
    senderFrame: win.webContents.mainFrame,
  };
  const value = {
    epoch: 3,
    width: 500,
    height: 400,
    region: { x: 20, y: 30, width: 300, height: 200 },
  };
  return {
    overlay,
    win,
    calls,
    selections,
    event,
    value,
    failures: () => failed,
  };
}
test("selected region becomes click-through before confirmation is delivered", () => {
  const f = fixture();
  assert(f.overlay.accept(f.event, f.value));
  assert.deepEqual(f.selections, [
    [{ x: -580, y: 80, width: 300, height: 200 }, 3],
  ]);
  assert(f.calls.some((c) => c[0] === "ignore" && c[1] === true));
  assert(f.calls.some((c) => c[0] === "focusable" && c[1] === false));
  assert.equal(f.overlay.accept(f.event, f.value), false);
});
test("other windows, subframes and expired geometry cannot select a target", () => {
  const f = fixture();
  for (const [event, value] of [
    [{}, f.value],
    [{ ...f.event, senderFrame: {} }, f.value],
    [f.event, { ...f.value, epoch: 2 }],
    [f.event, { ...f.value, width: 501 }],
    [f.event, { ...f.value, region: { x: -1, y: 0, width: 300, height: 200 } }],
    [
      f.event,
      { ...f.value, region: { x: 400, y: 0, width: 300, height: 200 } },
    ],
  ])
    assert.equal(f.overlay.accept(event, value), false);
  assert.deepEqual(f.selections, []);
});
test("display feedback uses a relative origin and is never an input surface", () => {
  const f = fixture();
  f.overlay.accept(f.event, f.value);
  f.overlay.update({
    point: { x: -450, y: 140 },
    region: f.selections[0][0],
    epoch: 3,
  });
  const scene = f.calls.filter((c) => c[0] === "scene").at(-1)[2];
  assert.deepEqual(scene.origin, { x: -600, y: 50 });
  assert.equal(scene.selecting, false);
  assert(!f.calls.some((c) => c[0] === "ignore" && c[1] === false));
});
test("closed or superseded overlays cannot publish or reopen", () => {
  const f = fixture();
  f.overlay.close();
  const count = f.calls.length;
  f.win.webContents.emit("did-finish-load");
  f.overlay.update({ point: { x: 100, y: 100 } });
  assert.equal(f.calls.length, count);
  assert.equal(f.failures(), 0);
});
test("renderer failure closes the overlay and revokes the controller once", () => {
  const f = fixture();
  f.win.webContents.emit("render-process-gone");
  f.win.webContents.emit("did-fail-load");
  assert.equal(f.failures(), 1);
  assert.equal(f.win.isDestroyed(), true);
});
test("internal recording temporarily includes the visible game pointer without intercepting clicks", () => {
  const f = fixture();
  let recording = false;
  f.overlay.captureVisible = () => recording;
  assert(f.overlay.accept(f.event, f.value));
  recording = true;
  f.overlay.refreshCaptureProtection();
  assert.deepEqual(f.calls.at(-1), ["protected", false]);
  recording = false;
  f.overlay.refreshCaptureProtection();
  assert.deepEqual(f.calls.at(-1), ["protected", true]);
  assert(f.calls.some((c) => c[0] === "ignore" && c[1] === true));
  f.overlay.close();
});
