const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { command, stroke, validScene } = require("../app/screen-ink");
const { ScreenInkWindow } = require("../app/screen-ink-window");
const bounds = { x: -1200, y: 20, width: 1200, height: 800 };
test("screen annotation parsing is explicit; unknown targets never become guessed marks", () => {
  for (const [input, shape, position] of [
    ["在屏幕左上角画一个红色的圆圈", "circle", "top-left"],
    ["画一条竖线", "line", "center"],
    ["draw a blue arrow on the top right of the screen", "arrow", "top-right"],
  ]) {
    const c = command(input);
    assert.equal(c?.shape, shape, input);
    assert.equal(c?.position, position, input);
    assert(
      validScene({ ...bounds, revision: 1, strokes: [stroke(c, 1, bounds)] }),
    );
  }
  assert.equal(command("清除屏幕上的标注")?.action, "clear");
  assert.equal(command("撤销上一笔")?.action, "undo");
  for (const input of [
    "不要画圆",
    "圈出微信图标",
    "画个圆然后点击付款",
    "可以画圆吗",
    "画猫",
  ])
    assert.equal(command(input), null, input);
});
function fixture() {
  let display = { id: 1, bounds, scaleFactor: 2 };
  const created = [],
    reports = [];
  const ink = new ScreenInkWindow({
    display: () => display,
    report: (...r) => reports.push(r),
    createWindow: () => {
      let destroyed = false;
      const contents = new EventEmitter(),
        sent = [];
      contents.mainFrame = {};
      contents.send = (...v) => sent.push(v);
      const win = {
        webContents: contents,
        sent,
        visible: false,
        isDestroyed: () => destroyed,
        setIgnoreMouseEvents: (v) => {
          win.ignore = v;
        },
        setContentProtection: (v) => {
          win.protected = v;
        },
        setBounds() {},
        hide: () => {
          win.visible = false;
        },
        showInactive: () => {
          win.visible = true;
        },
        destroy: () => {
          destroyed = true;
        },
      };
      created.push(win);
      return win;
    },
  });
  const ack = (w, revision = ink.revision) =>
    ink.accept(
      { sender: w.webContents, senderFrame: w.webContents.mainFrame },
      {
        revision,
        count: ink.strokes.length,
        width: bounds.width,
        height: bounds.height,
      },
    );
  return {
    ink,
    created,
    reports,
    ack,
    display: (d) => {
      display = d;
    },
  };
}
test("annotations show only after a current renderer ACK and clear fences stale ACKs", () => {
  const f = fixture();
  f.ink.apply(command("画圆"), 1);
  const w = f.created[0];
  assert.equal(w.ignore, true);
  assert.equal(w.protected, true);
  assert.equal(w.visible, false);
  w.webContents.emit("did-finish-load");
  assert.equal(f.ack(w), true);
  assert.equal(w.visible, true);
  assert.deepEqual(f.reports, [["drawn", 1]]);
  const old = f.ink.revision;
  f.ink.clear();
  assert.equal(w.visible, false);
  assert.equal(f.ack(w, old), false);
  f.ink.close();
});
test("undoing the last stroke cannot time out later or redisplay a stale frame", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.ink.apply(command("画圆"), 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.ink.apply({ action: "undo" }, 2);
  t.mock.timers.tick(4000);
  assert.deepEqual(f.reports, [
    ["drawn", 1],
    ["cleared", 2],
  ]);
  assert.equal(w.visible, false);
  f.ink.close();
});
test("renderer failure disposes the broken window; the next request gets a fresh renderer", () => {
  const f = fixture();
  f.ink.apply(command("画圆"), 1);
  const first = f.created[0];
  first.webContents.emit("render-process-gone");
  assert.equal(first.isDestroyed(), true);
  assert.deepEqual(f.reports, [["failed", 1]]);
  f.ink.apply(command("画横线"), 2);
  const second = f.created[1];
  second.webContents.emit("did-finish-load");
  assert.equal(f.ack(first), false);
  assert.equal(f.ack(second), true);
  f.ink.close();
});
test("screen changes discard old marks instead of moving them onto unrelated content", () => {
  const f = fixture();
  f.ink.apply(command("画圆"), 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.display({ id: 2, bounds, scaleFactor: 1 });
  f.ink.apply(command("画横线"), 2);
  assert.equal(f.ink.strokes.length, 1);
  assert.equal(f.ink.strokes[0].shape, "line");
  f.ink.close();
});
