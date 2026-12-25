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
    finish: (w, revision = ink.revision) =>
      ink.finish(
        { sender: w.webContents, senderFrame: w.webContents.mainFrame },
        {
          revision,
          count: ink.strokes.length,
          width: bounds.width,
          height: bounds.height,
        },
      ),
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
  assert.deepEqual(f.reports, [["drawing", 1]]);
  assert.equal(f.finish(w), true);
  assert.deepEqual(f.reports, [
    ["drawing", 1],
    ["drawn", 1],
  ]);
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
  f.finish(w);
  f.ink.apply({ action: "undo" }, 2);
  t.mock.timers.tick(4000);
  assert.deepEqual(f.reports, [
    ["drawing", 1],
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

test("stroke art commands are explicit and preserve letter case", () => {
  for (const text of [
    "画一棵圣诞树",
    "在屏幕上逐笔画圣诞树",
    "一笔一笔画圣诞树",
    "draw a christmas tree on the screen",
  ])
    assert.equal(command(text)?.kind, "tree", text);
  assert.equal(command("写字母 Hello")?.text, "Hello");
  assert.equal(command('write "Hello AnyDive"')?.text, "Hello AnyDive");
  assert.equal(command("画字母 ABC")?.kind, "letters");
  assert.equal(command("停止画画")?.action, "stop");
  assert.equal(command("撤销上一幅")?.action, "undo");
  for (const text of [
    "不要画圣诞树",
    "可以画字母 ABC 吗",
    "画圣诞树然后发送",
    "画字母 <svg>",
    "在通话里画圣诞树",
  ])
    assert.equal(command(text), null, text);
});
test("paths are numeric bounded pen strokes, never SVG/HTML or unbounded commands", () => {
  const good = {
    id: 1,
    shape: "path",
    color: "blue",
    path: [
      ["M", 0, 0],
      ["Q", 200, 100, 500, 500],
      ["C", 600, 700, 800, 900, 1000, 1000],
    ],
  };
  const scene = (strokes) => ({ revision: 1, ...bounds, strokes });
  assert(validScene(scene([good])));
  for (const patch of [
    { path: "M0 0 onload=alert(1)" },
    {
      path: [
        ["M", 0, 0],
        ["L", Infinity, 2],
      ],
    },
    {
      path: [
        ["M", 0, 0],
        ["L", 1001, 2],
      ],
    },
    {
      path: [
        ["M", 0, 0],
        ["A", 1, 2, 3, 4],
      ],
    },
    {
      path: [
        ["M", 0, 0],
        ["M", 1, 2],
      ],
    },
    { path: [["M", 0, 0], ["Z"], ["L", 1, 2]] },
    { durationMs: 30001 },
    { width: Infinity },
    { color: "url(https://bad.invalid)" },
  ])
    assert.equal(validScene(scene([{ ...good, ...patch }])), false);
  assert.equal(validScene({ ...scene([good]), play: [2] }), false);
  assert.equal(validScene({ ...scene([good]), play: [1, 1] }), false);
});
test("tree and all Latin letter cases generate valid paths at different aspect ratios without text glyphs", () => {
  const { artwork, alphabet } = require("../app/ink-art");
  for (const b of [
    { width: 1200, height: 800 },
    { width: 800, height: 1200 },
    { width: 400, height: 300 },
  ]) {
    for (const request of [
      { kind: "tree" },
      { kind: "heart" },
      ...Object.keys(alphabet).map((text) => ({ kind: "letters", text })),
    ]) {
      const strokes = artwork(request, b).map((s, i) => ({ ...s, id: i + 1 }));
      assert(strokes.length > 0);
      assert(strokes.every((s) => s.shape === "path" && !s.text));
      assert(
        validScene({ ...b, revision: 1, strokes }),
        JSON.stringify(request),
      );
    }
  }
  assert.notDeepEqual(
    artwork({ kind: "letters", text: "A" }, bounds),
    artwork({ kind: "letters", text: "a" }, bounds),
  );
  assert.throws(
    () => artwork({ kind: "letters", text: "你好" }, bounds),
    /supports/,
  );
  assert.throws(
    () => artwork({ kind: "letters", text: "a".repeat(33) }, bounds),
    /supports/,
  );
});
test("stroke timelines are sequential, finite and bounded", () => {
  const { timeline } = require("../app/screen-ink");
  const rows = timeline([
    { id: 1, durationMs: 300 },
    { id: 2, durationMs: 120 },
  ]);
  assert.deepEqual(rows, [
    { id: 1, start: 0, duration: 300, end: 300 },
    { id: 2, start: 345, duration: 120, end: 465 },
  ]);
  const strokes = Array.from({ length: 40 }, (_, i) => ({
    ...stroke(command("画圆"), i + 1, bounds),
    durationMs: 900,
  }));
  assert.equal(validScene({ ...bounds, revision: 1, strokes }), false);
  assert.equal(validScene({ ...bounds, revision: 1, strokes, play: [] }), true);
});
test("ready ACK is not completion; wrong, duplicate and stale finish ACKs cannot finish drawing", () => {
  const f = fixture();
  f.ink.apply({ action: "art", kind: "tree" }, 7);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  assert.equal(f.finish(w), false);
  assert.equal(f.ack(w), true);
  assert.deepEqual(f.reports, [["drawing", 7]]);
  assert.equal(
    f.ink.finish(
      { sender: {}, senderFrame: w.webContents.mainFrame },
      { revision: f.ink.revision },
    ),
    false,
  );
  assert.equal(f.finish(w), true);
  assert.equal(f.finish(w), false);
  const old = f.ink.revision;
  f.ink.clear();
  assert.equal(f.finish(w, old), false);
  f.ink.close();
});
test("superseding a drawing drops the unfinished group but retains completed earlier drawings", () => {
  const f = fixture();
  f.ink.apply(command("画圆"), 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  const kept = f.ink.strokes[0].id;
  f.ink.apply({ action: "art", kind: "tree" }, 2);
  f.ack(w);
  const old = f.ink.revision;
  f.ink.apply({ action: "art", kind: "letters", text: "ABC" }, 3);
  assert.equal(f.ink.strokes[0].id, kept);
  assert.equal(new Set(f.ink.strokes.map((s) => s.group)).size, 2);
  assert.equal(f.finish(w, old), false);
  f.ink.apply({ action: "stop" }, 4);
  assert.deepEqual(
    f.ink.strokes.map((s) => s.id),
    [kept],
  );
  assert.equal(f.ink.pendingGroup, null);
  f.ink.close();
});
test("undo removes a whole completed illustration and stop does not fast-forward it", () => {
  const f = fixture();
  f.ink.apply({ action: "art", kind: "tree" }, 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  assert.equal(f.ink.strokes.length, 26);
  f.ink.apply({ action: "undo" }, 2);
  assert.equal(f.ink.strokes.length, 0);
  assert.equal(w.visible, false);
  f.ink.close();
});
test("invalid replacement leaves a valid drawing untouched, and caller mutation cannot alter accepted paths", () => {
  const f = fixture();
  const paths = [
    {
      shape: "path",
      color: "red",
      path: [
        ["M", 0, 0],
        ["L", 100, 100],
      ],
    },
  ];
  f.ink.apply({ action: "paths", strokes: paths }, 1);
  const revision = f.ink.revision;
  paths[0].path[1][1] = 900;
  assert.equal(f.ink.strokes[0].path[1][1], 100);
  assert.throws(() =>
    f.ink.apply(
      {
        action: "paths",
        strokes: [
          {
            shape: "path",
            color: "red",
            path: [
              ["M", 0, 0],
              ["L", Infinity, 5],
            ],
          },
        ],
      },
      2,
    ),
  );
  assert.equal(f.ink.revision, revision);
  assert.equal(f.ink.strokes[0].path[1][1], 100);
  f.ink.close();
});
test("missing completion expires even after renderer-ready, with no late resurrection", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.ink.apply({ action: "art", kind: "tree" }, 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  const old = f.ink.revision;
  t.mock.timers.tick(31000);
  assert.equal(w.isDestroyed(), true);
  assert.equal(f.reports.at(-1)[0], "failed");
  assert.equal(f.finish(w, old), false);
  f.ink.apply(command("画圆"), 2);
  const next = f.created[1];
  next.webContents.emit("did-finish-load");
  assert.equal(f.ack(next), true);
  assert.equal(f.finish(next), true);
  w.webContents.emit("did-fail-load");
  assert.equal(next.isDestroyed(), false);
  assert.equal(f.reports.at(-1)[0], "drawn");
  f.ink.close();
});

test("empty or over-budget replacement never cancels an accepted drawing", () => {
  const f = fixture();
  f.ink.apply({ action: "art", kind: "tree" }, 1);
  const revision = f.ink.revision;
  const strokes = f.ink.strokes;
  for (const next of [
    [],
    Array.from({ length: 40 }, () => ({
      shape: "line",
      color: "red",
      points: [0, 0, 100, 100],
      durationMs: 900,
    })),
  ]) {
    assert.throws(() => f.ink.apply({ action: "paths", strokes: next }, 2));
    assert.equal(f.ink.revision, revision);
    assert.equal(f.ink.strokes, strokes);
  }
  f.ink.close();
});

test("window creation and play IPC failures are bounded and the next request recovers", () => {
  const f = fixture();
  const create = f.ink.createWindow;
  f.ink.createWindow = () => {
    throw Error("creation failed");
  };
  assert.throws(() => f.ink.apply(command("画圆"), 1), /creation failed/);
  assert.equal(f.ink.strokes.length, 0);
  f.ink.createWindow = create;
  f.ink.apply(command("画圆"), 2);
  const broken = f.created[0];
  broken.webContents.emit("did-finish-load");
  broken.webContents.send = () => {
    throw Error("IPC failed");
  };
  assert.equal(f.ack(broken), false);
  assert.equal(broken.isDestroyed(), true);
  f.ink.apply(command("画圆"), 3);
  const next = f.created[1];
  next.webContents.emit("did-finish-load");
  assert.equal(f.ack(next), true);
  assert.equal(f.finish(next), true);
  assert.deepEqual(f.reports, [
    ["failed", 1],
    ["failed", 2],
    ["drawing", 3],
    ["drawn", 3],
  ]);
  f.ink.close();
});

test("cancel before first readiness ACK suppresses both late readiness and completion", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.ink.apply({ action: "art", kind: "tree" }, 1);
  const old = f.ink.revision;
  const w = f.created[0];
  f.ink.cancelPending();
  w.webContents.emit("did-finish-load");
  assert.equal(f.ack(w, old), false);
  assert.equal(f.finish(w, old), false);
  t.mock.timers.tick(40000);
  assert.equal(w.visible, false);
  assert.deepEqual(f.reports, []);
  f.ink.close();
});

test("moving to another display hides old pixels until the new scene is acknowledged", () => {
  const f = fixture();
  f.ink.apply(command("画圆"), 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  assert.equal(w.visible, true);
  f.display({ id: 2, bounds, scaleFactor: 2 });
  f.ink.apply({ action: "art", kind: "letters", text: "A" }, 2);
  assert.equal(w.visible, false);
  assert(f.ink.strokes.every((s) => s.shape === "path"));
  f.ack(w);
  assert.equal(w.visible, true);
  f.ink.close();
});
test("extra fields cannot sneak markup or malformed path data into primitive strokes", () => {
  const f = fixture();
  f.ink.apply(
    {
      action: "paths",
      strokes: [
        {
          shape: "circle",
          color: "red",
          points: [0, 0, 100, 100],
          path: "bad",
          markup: "<script>",
        },
      ],
    },
    1,
  );
  assert.equal(f.ink.strokes[0].path, undefined);
  assert.equal(f.ink.strokes[0].markup, undefined);
  f.ink.close();
});
