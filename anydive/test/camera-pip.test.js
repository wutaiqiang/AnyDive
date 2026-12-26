const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { CameraPip, fit } = require("../app/camera-pip");
const jpeg = "data:image/jpeg;base64,/9j/AA==";
function fixture(t) {
  let now = 0,
    allowed = true,
    recording = false;
  const windows = [],
    changes = [];
  const area = { x: -1200, y: 40, width: 1200, height: 800 };
  const pip = new CameraPip({
    clock: () => now,
    allowed: () => allowed,
    workArea: () => area,
    captureVisible: () => recording,
    changed: (v) => changes.push(v),
    createWindow: (bounds) => {
      const w = new EventEmitter();
      Object.assign(w, {
        bounds,
        frames: [],
        isDestroyed: () => !!w.destroyed,
        setFocusable: (value) => {
          w.focusable = value;
        },
        setContentProtection: (value) => {
          w.protected = value;
        },
        setIgnoreMouseEvents: (value) => {
          w.through = value;
        },
        getBounds: () => w.bounds,
        setBounds: (v) => {
          w.bounds = v;
        },
        showInactive: () => {
          w.shown = true;
        },
        destroy: () => {
          w.destroyed = true;
          w.emit("closed");
        },
      });
      w.webContents = new EventEmitter();
      w.webContents.mainFrame = {};
      w.webContents.send = (...args) => w.frames.push(args);
      windows.push(w);
      return w;
    },
  });
  t.after(() => pip.close());
  const open = () => {
    pip.open();
    const win = pip.window;
    win.webContents.emit("did-finish-load");
    return {
      win,
      event: {
        sender: win.webContents,
        senderFrame: win.webContents.mainFrame,
      },
    };
  };
  return {
    pip,
    open,
    windows,
    changes,
    area,
    at: (value) => {
      now = value;
    },
    allow: (v) => {
      allowed = v;
    },
    record: (v) => {
      recording = v;
    },
    offer: (sequence, value = {}) =>
      pip.offer({ epoch: pip.epoch, sequence, image: jpeg, ...value }),
  };
}
test("PiP dimensions resize independently and clamp on negative-origin or removed displays", () => {
  const area = { x: -1200, y: 40, width: 1200, height: 800 };
  const a = fit({ x: 9000, y: -999, width: 310, height: 610 }, area);
  assert.deepEqual(a, { x: -310, y: 40, width: 310, height: 610 });
  assert.equal(fit({ width: 590, height: 170 }, area).height, 170);
  assert.deepEqual(
    fit(
      { x: NaN, y: Infinity, width: Infinity },
      { x: 0, y: 0, width: 100, height: 90 },
    ),
    { x: 0, y: 0, width: 100, height: 90 },
  );
});
test("PiP reuses local frames, no focus; bounded in-flight + newest frame replaces intermediates", (t) => {
  const f = fixture(t),
    { win, event } = f.open();
  assert.equal(win.focusable, false);
  assert.equal(win.shown, true);
  assert.equal(win.protected, true);
  assert(f.offer(1));
  f.at(80);
  assert(f.offer(2));
  f.at(160);
  assert(f.offer(3));
  assert.equal(win.frames.length, 1);
  assert.equal(f.pip.pending.sequence, 3);
  assert(f.pip.acknowledge(event, { epoch: f.pip.epoch, sequence: 1 }));
  assert.equal(win.frames.length, 2);
  assert.equal(win.frames[1][1].sequence, 3);
  assert(f.pip.acknowledge(event, { epoch: f.pip.epoch, sequence: 3 }));
  assert.equal(f.pip.inflight, null);
  assert.equal(f.pip.acknowledge(event, { epoch: f.pip.epoch }), false);
});
test("PiP rejects stale epochs/sequences, oversized/bad frames and hostile senders", (t) => {
  const f = fixture(t),
    { event } = f.open();
  for (const change of [
    { epoch: -1 },
    { sequence: 1.1 },
    { image: "file:///private" },
    { image: jpeg + "A".repeat(900000) },
  ])
    assert.equal(f.offer(1, change), false);
  assert(f.offer(1));
  assert.equal(f.offer(2), false);
  f.at(80);
  assert.equal(f.offer(1), false);
  for (const e of [{}, { ...event, senderFrame: {} }, { ...event, sender: {} }])
    assert.equal(
      f.pip.acknowledge(e, { epoch: f.pip.epoch, sequence: 1 }),
      false,
    );
  assert.equal(
    f.pip.acknowledge(event, { epoch: f.pip.epoch - 1, sequence: 1 }),
    false,
  );
});
test("close and replacement invalidate old load/error/ACK callbacks and preserve resized bounds", (t) => {
  const f = fixture(t);
  f.pip.open();
  const old = f.pip.window,
    epoch = f.pip.epoch;
  old.bounds = { x: -700, y: 90, width: 440, height: 220 };
  old.emit("resize");
  f.pip.close();
  const { win, event } = f.open();
  assert.deepEqual(win.bounds, old.bounds);
  old.webContents.emit("did-finish-load");
  old.webContents.emit("render-process-gone");
  assert.equal(f.pip.window, win);
  assert.equal(f.pip.acknowledge(event, { epoch, sequence: 1 }), false);
  assert(f.offer(1));
  f.allow(false);
  f.at(80);
  assert.equal(f.offer(2), false);
  assert.equal(f.pip.window, null);
  assert.throws(() => f.pip.open(), /Turn on/);
});
test("click-through is explicit, recording protection follows recording, display changes clamp bounds", (t) => {
  const f = fixture(t),
    { win } = f.open();
  f.pip.through(true);
  assert.equal(win.through, true);
  f.record(true);
  f.pip.refreshCaptureProtection();
  assert.equal(win.protected, false);
  f.record(false);
  f.pip.refreshCaptureProtection();
  assert.equal(win.protected, true);
  win.bounds = { x: 2000, y: 2000, width: 250, height: 600 };
  f.pip.refit();
  assert.deepEqual(win.bounds, { x: -250, y: 240, width: 250, height: 600 });
  f.pip.hint({ revision: 2 });
  assert.equal(win.frames.at(-1)[0], "cameraPipHint");
  win.webContents.emit("render-process-gone");
  assert.equal(f.pip.window, null);
});
test("unresponsive renderer closes with no frame backlog", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.pip.open();
  t.mock.timers.tick(5001);
  assert.equal(f.pip.window, null);
  const { win } = f.open();
  f.offer(1);
  f.at(80);
  f.offer(2);
  t.mock.timers.tick(2501);
  assert.equal(win.destroyed, true);
  assert.equal(f.pip.pending, null);
});
test("native input automatically passes through PiP without hiding it or overriding owner preference", (t) => {
  const f = fixture(t),
    { win } = f.open();
  f.pip.setExecuting(true);
  assert.equal(win.through, true);
  assert.equal(f.pip.snapshot().passThrough, false);
  f.pip.through(false);
  assert.equal(win.through, true);
  f.pip.setExecuting(false);
  assert.equal(win.through, false);
  f.pip.through(true);
  f.pip.setExecuting(true);
  f.pip.setExecuting(false);
  assert.equal(win.through, true);
  f.pip.close();
  f.pip.setExecuting(true);
  const next = f.open();
  assert.equal(next.win.through, true);
});
