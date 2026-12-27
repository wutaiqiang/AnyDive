const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { command, stroke, validScene } = require("../app/screen-ink");
const { romanizeName } = require("../app/screen-ink");
const { ScreenInkWindow } = require("../app/screen-ink-window");
const { resolveLetteringRequest } = require("../app/lettering-request");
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
    "画独角兽",
  ])
    assert.equal(command(input), null, input);
});
// Older lifecycle cases assert the compact part; dedicated scene tests below
// assert the new measured provenance separately.
function reportSummary(reports) {
  return reports.map((r) =>
    r.length < 3
      ? r
      : [
          r[0],
          r[1],
          {
            pieces: r[2].pieces.map(({ kind, text }) => ({
              kind,
              ...(text && { text }),
            })),
          },
        ],
  );
}
function fixture(options = {}) {
  let display = { id: 1, bounds, scaleFactor: 2 };
  const created = [],
    reports = [];
  const ink = new ScreenInkWindow({
    ...options,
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
test("completed lettering remains reference-only after fade, while clears and scope/display boundaries invalidate edit references", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 1000;
  const f = fixture({ lifetime: () => 10000, now: () => now });
  const token = { owner: true, scope: "desktop" };
  f.ink.apply(
    { action: "art", kind: "letters", text: "2027年新年快乐" },
    token,
  );
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  assert.deepEqual(f.ink.snapshot({ history: true }).recent, []);
  f.finish(w);
  const receipt = f.reports.at(-1)[2];
  assert.equal(receipt.pieces[0].text, "2027年新年快乐");
  assert.equal(receipt.pieces[0].id, "1:0");
  assert.equal(receipt.pieces[0].complete, true);
  assert.deepEqual(receipt.pieces[0].bounds, f.ink.snapshot().pieces[0].bounds);
  assert.equal(receipt.coordinateSpace, "display-local-logical");
  t.mock.timers.tick(10000);
  t.mock.timers.tick(500);
  now += 10500;
  const state = f.ink.snapshot({ history: true });
  assert.deepEqual(state.pieces, []);
  assert.deepEqual(state.recent, [
    {
      kind: "letters",
      text: "2027年新年快乐",
      bounds: receipt.pieces[0].bounds,
      completedAt: 1000,
      visible: false,
      referenceOnly: true,
    },
  ]);
  assert.equal(
    state.recent[0].id,
    undefined,
    "an expired referent cannot authorize replacement by id",
  );
  assert.equal(f.ink.snapshot().recent, undefined);
  assert.deepEqual(f.ink.snapshot({ history: true, scope: "call" }).recent, []);
  now = 122000;
  assert.deepEqual(f.ink.snapshot({ history: true }).recent, []);
  now = 12000;
  f.ink.apply({ action: "clear", kind: "letters" }, token);
  assert.deepEqual(f.ink.snapshot({ history: true }).recent, []);
  f.ink.apply({ action: "art", kind: "letters", text: "ABC" }, token);
  f.ack(w);
  f.finish(w);
  f.display({ id: 2, bounds, scaleFactor: 2 });
  assert.deepEqual(f.ink.snapshot({ history: true }).recent, []);
  f.ink.close();
});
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
  assert.deepEqual(reportSummary(f.reports), [["drawing", 1]]);
  assert.equal(f.finish(w), true);
  assert.deepEqual(reportSummary(f.reports), [
    ["drawing", 1],
    ["drawn", 1, { pieces: [{ kind: "circle" }] }],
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
  assert.deepEqual(reportSummary(f.reports), [
    ["drawing", 1],
    ["drawn", 1, { pieces: [{ kind: "circle" }] }],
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
  assert.deepEqual(reportSummary(f.reports), [["failed", 1]]);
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
test("natural lettering, fixed placement and named clear commands stay local without guessing prose", () => {
  assert.deepEqual(command("OK 写一个Merry Christmas在圣诞树的上面"), {
    action: "art",
    kind: "letters",
    text: "Merry Christmas",
    position: "above-tree",
  });
  assert.deepEqual(command("在圣诞树上面写字母 Merry Christmas"), {
    action: "art",
    kind: "letters",
    text: "Merry Christmas",
    position: "above-tree",
  });
  assert.equal(command("补充写英文字母 AbCd 吧").text, "AbCd");
  assert.equal(command("在屏幕左上角写字母 ABC").position, "top-left");
  assert.equal(command("在右边画太阳").position, "right");
  assert.deepEqual(command("写英文字母"), { action: "ask", kind: "letters" });
  assert.deepEqual(command("清除屏幕上的圣诞树"), {
    action: "clear",
    kind: "tree",
  });
  assert.deepEqual(command("让圣诞树消退"), { action: "clear", kind: "tree" });
  for (const s of [
    "清楚圣诞树的历史",
    "不要清除圣诞树",
    "清除圣诞树然后点击链接",
    "写邮件给 John",
    "画在某个人脸上",
    "让圣诞树",
  ])
    assert.equal(command(s), null, s);
});
test("pinyin lettering is a local command and strips tones without guessing negated prose", () => {
  assert.deepEqual(command("在屏幕上写拼音 ZhangSan"), {
    action: "art",
    kind: "letters",
    text: "ZhangSan",
    pinyin: true,
  });
  assert.deepEqual(command("写拼音：zhāng sān"), {
    action: "art",
    kind: "letters",
    text: "zhang san",
    pinyin: true,
  });
  assert.deepEqual(command("把张伟的拼音写在屏幕上"), {
    action: "art",
    kind: "letters",
    text: "张伟",
    pinyin: true,
    romanize: true,
  });
  assert.deepEqual(command("屏幕上写拼音"), {
    action: "ask",
    kind: "letters",
    pinyin: true,
  });
  assert.deepEqual(command("清除屏幕上的拼音"), {
    action: "clear",
    kind: "letters",
  });
  for (const s of [
    "不要写拼音 ZhangSan",
    "把拼音发给张三",
    "写拼音 ZhangSan 然后点击",
    "写拼音 ZhangSan 的拼音",
  ])
    assert.equal(command(s), null, s);
});
test("Chinese names resolve to bounded pinyin strokes before the renderer starts", () => {
  const request = resolveLetteringRequest(
    command("在屏幕上写张伟的拼音"),
    (text) => (text === "张伟" ? ["zhang", "wei"] : []),
  );
  assert.equal(request.text, "zhang wei");
  assert.equal(request.pinyin, undefined);
  assert.equal(request.romanize, undefined);
  assert.throws(
    () => resolveLetteringRequest(command("写张伟的拼音"), () => []),
    /Could not convert that text to pinyin/,
  );
  const f = fixture();
  f.ink.apply(request, 1);
  assert(f.ink.strokes.length > 0);
  assert(f.ink.strokes.every((s) => s.artKind === "letters"));
  f.ink.close();
});
test("live praise and word-count phrasing still reach the pinyin drawing command", () => {
  assert.deepEqual(command("不错不错 在屏幕上写无太强三个字的拼音"), {
    action: "art",
    kind: "letters",
    text: "无太强",
    pinyin: true,
    romanize: true,
  });
  assert.equal(romanizeName("无太强三个字"), "无太强");
  assert.equal(romanizeName("好呀好呀写吧"), "");
  assert.equal(romanizeName("张伟"), "张伟");
});
test("numeric characters inside a Chinese name are never stripped as word counts", () => {
  for (const name of ["张三", "李四", "王一", "李十三", "那英", "张好"]) {
    assert.equal(romanizeName(name), name);
    assert.equal(command(`写${name}的拼音`)?.text, name);
    assert.equal(command(`写${name}三个字的拼音`)?.text, name);
    assert.equal(romanizeName(`${name}这两个字`), name);
  }
  for (const input of [
    "好呀好呀写吧",
    "好的",
    "可以",
    "请写出来",
    "不要写",
    "然后点击",
  ])
    assert.equal(romanizeName(input), "", input);
});
test("pinyin ü keeps its two dots instead of silently changing the name to u", () => {
  const { artwork, normalizeLetteringText } = require("../app/ink-art");
  for (const text of ["lǚ", "lǜ", "lü", "lu\u0308\u0300"]) {
    assert.equal(command(`写拼音 ${text}`).text, "lü");
    assert.equal(normalizeLetteringText(text), "lü");
  }
  assert.equal(normalizeLetteringText("LǙ"), "LÜ");
  const request = resolveLetteringRequest(command("写吕布的拼音"), () => [
    "lü",
    "bu",
  ]);
  assert.equal(request.text, "lü bu");
  const strokes = artwork(request, bounds).map((s, i) => ({ ...s, id: i + 1 }));
  assert(validScene({ ...bounds, revision: 1, strokes }));
  assert.equal(
    artwork({ kind: "letters", text: "lü" }, bounds).length,
    artwork({ kind: "letters", text: "lu" }, bounds).length + 2,
  );
});
test("all built-in sketches and the full upper/lower alphabet are bounded numeric paths on portrait and wide screens", () => {
  const { artwork } = require("../app/ink-art");
  const { artKinds } = require("../app/screen-ink");
  for (const b of [
    bounds,
    { width: 900, height: 1600 },
    { width: 3440, height: 1440 },
  ]) {
    for (const kind of artKinds) {
      const requests =
        kind === "letters"
          ? [
              "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
              "abcdefghijklmnopqrstuvwxyz",
              "0123456789 .,!?+-",
            ].map((text) => ({ kind, text }))
          : [{ kind }];
      for (const request of requests) {
        const strokes = artwork(request, b).map((s, i) => ({
          ...s,
          id: i + 1,
        }));
        assert(
          validScene({ ...b, revision: 1, strokes }),
          JSON.stringify(request),
        );
      }
    }
  }
});

test("animal templates are available to the model tool and preserve independent scene pieces", (t) => {
  const { intent, tool } = require("../app/screen-ink-tool");
  const f = fixture();
  t.after(() => f.ink.close());
  const kinds = [
    "bird",
    "rabbit",
    "dog",
    "turtle",
    "duck",
    "whale",
    "elephant",
    "tiger",
    "lion",
    "owl",
  ];
  for (const kind of kinds) {
    assert(
      tool.parameters.properties.requests.items.properties.kind.enum.includes(
        kind,
      ),
    );
    assert.equal(intent({ requests: [{ action: "art", kind }] }).kind, kind);
  }
  f.ink.apply(
    intent({
      requests: [
        { action: "art", kind: "bird", label: "鸟" },
        {
          action: "art",
          kind: "rabbit",
          label: "兔子",
          position: "right-of-object",
          anchor: "request:0",
        },
      ],
    }),
    91,
  );
  assert.deepEqual(
    [...new Set(f.ink.strokes.map((s) => s.artKind))],
    ["bird", "rabbit"],
  );
  assert.equal(new Set(f.ink.strokes.map((s) => s.pieceId)).size, 2);
  assert(
    validScene({ ...bounds, revision: f.ink.revision, strokes: f.ink.strokes }),
  );
});
test("completed tree can be cleared by name without erasing supplemental letters or accepting a stale ACK", () => {
  const f = fixture();
  f.ink.apply(command("画圣诞树"), 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  f.ink.apply(command("OK 写一个Merry Christmas在圣诞树的上面"), 2);
  const ys = (kind) =>
    f.ink.strokes
      .filter((s) => s.artKind === kind)
      .flatMap((s) =>
        s.path.flatMap((c) => c.slice(2).filter((_, i) => i % 2 === 0)),
      );
  assert(Math.max(...ys("letters")) < Math.min(...ys("tree")));
  f.ack(w);
  f.finish(w);
  const old = f.ink.revision;
  f.ink.apply(command("清除屏幕上的圣诞树"), 3);
  assert(
    f.ink.strokes.length > 0 &&
      f.ink.strokes.every((s) => s.artKind === "letters"),
  );
  assert.equal(f.ack(w, old), false);
  f.ink.apply(command("清除画画"), 4);
  assert.equal(f.ink.strokes.length, 0);
  assert.equal(w.visible, false);
  assert.throws(
    () => f.ink.apply(command("写一个Hello在圣诞树的上面"), 5),
    /first/,
  );
  f.ink.close();
});
test("expiry begins only at completion, fades one group and cannot clear a later drawing", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture({ lifetime: () => 10000 });
  f.ink.apply(command("画爱心"), 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  t.mock.timers.tick(2000);
  assert(f.ink.strokes.length);
  f.finish(w);
  t.mock.timers.tick(6000);
  f.ink.apply(command("写字母 AbC"), 2);
  f.ack(w);
  f.finish(w);
  t.mock.timers.tick(4000);
  assert.equal(w.sent.at(-1)[0], "inkFade");
  t.mock.timers.tick(450);
  assert(
    f.ink.strokes.length && f.ink.strokes.every((s) => s.artKind === "letters"),
  );
  f.ink.apply(command("清除画画"), 3);
  f.ink.apply(command("画太阳"), 4);
  f.ack(w);
  f.finish(w);
  t.mock.timers.tick(6000);
  assert(f.ink.strokes.every((s) => s.artKind === "sun"));
  f.ink.close();
  t.mock.timers.tick(30000);
  assert.equal(w.visible, false);
});
test("expiration never restarts a newer in-flight drawing and keep mode schedules no cleanup", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture({ lifetime: () => 10000 });
  f.ink.apply(command("画太阳"), 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  t.mock.timers.tick(9900);
  f.ink.lifetime = () => 0;
  f.ink.apply(command("写字母 ABC"), 2);
  f.ack(w);
  const revision = f.ink.revision;
  t.mock.timers.tick(200);
  assert.equal(f.ink.revision, revision);
  assert.equal(
    w.sent.some((s) => s[0] === "inkFade"),
    false,
  );
  f.finish(w);
  t.mock.timers.tick(450);
  t.mock.timers.tick(30000);
  assert(
    f.ink.strokes.length && f.ink.strokes.every((s) => s.artKind === "letters"),
  );
  f.ink.close();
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
    () => artwork({ kind: "letters", text: "😅" }, bounds),
    /supports/,
  );
  assert.throws(
    () => artwork({ kind: "letters", text: "a".repeat(33) }, bounds),
    /supports/,
  );
});
test("Christmas tree emphasizes red decorations, green branches and a white-trimmed Santa cap", () => {
  const { artwork } = require("../app/ink-art");
  const strokes = artwork({ kind: "tree" }, { width: 1000, height: 1000 });
  assert.equal(strokes.length, 29);
  assert(strokes.every((s) => ["red", "green", "white"].includes(s.color)));
  assert(
    strokes.filter((s) => s.color === "red").length >
      strokes.filter((s) => s.color === "green").length,
  );
  const top = strokes.filter((s) =>
    s.path.every((c) => c.slice(1).every((n, i) => i % 2 === 0 || n < 280)),
  );
  assert.equal(top.length, 7, "cap outline, four hatches, brim and pom-pom");
  assert(top.some((s) => s.color === "red" && s.path.at(-1)[0] === "Z"));
  assert(top.some((s) => s.color === "white" && s.path.at(-1)[0] === "Z"));
  assert(
    top.every((s) => !s.effect),
    "cap stays stable; only ornaments twinkle",
  );
  assert.equal(strokes.filter((s) => s.effect === "twinkle").length, 8);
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
  assert.deepEqual(reportSummary(f.reports), [["drawing", 7]]);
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
test("additive instructions queue behind unfinished ink; stop cancels only unfinished work", () => {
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
  assert.equal(f.ink.queue.length, 1);
  assert.equal(f.ink.revision, old);
  assert.equal(f.finish(w, old), true);
  assert.equal(f.ink.queue.length, 0);
  assert(f.ink.strokes.some((s) => s.artKind === "tree"));
  assert(f.ink.strokes.some((s) => s.artKind === "letters"));
  f.ink.apply({ action: "stop" }, 4);
  assert.equal(f.ink.strokes[0].id, kept);
  assert(f.ink.strokes.some((s) => s.artKind === "tree"));
  assert(!f.ink.strokes.some((s) => s.artKind === "letters"));
  assert.equal(f.ink.pendingGroup, null);
  f.ink.close();
});

test("rapid relative follow-up waits for the anchor ACK and records each object exactly once", async (t) => {
  const f = fixture();
  t.after(() => f.ink.close());
  const first = { owner: true, scope: "desktop", revision: 1 };
  const next = { owner: true, scope: "desktop", revision: 2 };
  f.ink.apply({ action: "art", kind: "rabbit", position: "left" }, first);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  const anchor = f.ink.snapshot().pieces[0];
  const before = structuredClone(f.ink.strokes);
  const request = {
    action: "art",
    kind: "tiger",
    position: "right-of-object",
    anchor: anchor.id,
  };
  const waiting = f.ink.applyAndWait(request, next);
  request.kind = "owl"; // Caller mutation cannot change admitted queued input.
  assert.deepEqual(f.ink.strokes, before);
  assert.equal(f.ink.queue.length, 1);
  assert.equal(f.reports.filter(([s]) => s === "drawn").length, 0);
  f.finish(w);
  assert.equal(f.ink.queue.length, 0);
  assert.deepEqual(f.ink.strokes.slice(0, before.length), before);
  f.ack(w);
  f.finish(w);
  assert.equal((await waiting).result, "drawn");
  assert.deepEqual(
    f.reports.filter(([s]) => s === "drawn").map(([, token]) => token),
    [first, next],
  );
  const pieces = f.ink.snapshot().pieces;
  assert.deepEqual(
    pieces.map((p) => p.kind),
    ["rabbit", "tiger"],
  );
  assert(pieces[1].bounds.x > pieces[0].bounds.x + pieces[0].bounds.width);
});

test("queued drawing is cancellable before commit; a new intent/display/clear cannot resurrect it", async (t) => {
  for (const mode of [
    "abort",
    "intent",
    "display",
    "clear",
    "renderer-failure",
  ]) {
    const f = fixture();
    t.after(() => f.ink.close());
    const first = { owner: true, scope: "desktop" },
      next = { owner: true, scope: "desktop" };
    f.ink.apply({ action: "art", kind: "tree" }, first);
    const w = f.created[0];
    w.webContents.emit("did-finish-load");
    f.ack(w);
    let current = true;
    const controller = new AbortController();
    const waiting = f.ink.applyAndWait(
      { action: "art", kind: "letters", text: "ABC" },
      next,
      controller.signal,
      () => current,
    );
    if (mode === "abort") {
      const rejected = assert.rejects(waiting, { name: "AbortError" });
      controller.abort();
      await rejected;
    } else {
      if (mode === "intent") current = false;
      if (mode === "display") f.display({ id: 2, bounds, scaleFactor: 2 });
      if (mode === "clear") f.ink.clear();
      if (mode === "renderer-failure")
        w.webContents.emit("render-process-gone");
      else if (mode !== "clear") f.finish(w);
      assert.equal((await waiting).result, "failed");
    }
    if (mode === "abort") f.finish(w);
    assert.equal(f.ink.queue.length, 0);
    assert(!f.ink.strokes.some((s) => s.artKind === "letters"));
    assert(!f.reports.some(([s, token]) => s === "drawn" && token === next));
  }
});
test("undo removes a whole completed illustration and stop does not fast-forward it", () => {
  const f = fixture();
  f.ink.apply({ action: "art", kind: "tree" }, 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  assert.equal(f.ink.strokes.length, 29);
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
  assert.deepEqual(reportSummary(f.reports), [
    ["failed", 1],
    ["failed", 2],
    ["drawing", 3],
    ["drawn", 3, { pieces: [{ kind: "circle" }] }],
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
  assert.deepEqual(reportSummary(f.reports), [["failed", 1]]);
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
test("ink is capture-protected except during explicit internal recording, and restoration keeps mouse passthrough", () => {
  let recording = false;
  const f = fixture({ captureVisible: () => recording });
  f.ink.apply(command("画圆"), 1);
  const window = f.created[0];
  assert.equal(window.protected, true);
  recording = true;
  f.ink.refreshCaptureProtection();
  assert.equal(window.protected, false);
  assert.equal(window.ignore, true);
  recording = false;
  f.ink.refreshCaptureProtection();
  assert.equal(window.protected, true);
  f.ink.clear();
});

test("spoken compound drawings are fully parsed, not silently reduced to the first action", () => {
  for (const text of [
    "在屏幕上画一个圣诞树 然后写上Merry Christmas",
    "嗨and在屏幕上画一个圣诞树然后写上Merry Christmas",
    "画个圣诞树+写上merry Christmas",
  ]) {
    const r = command(text);
    assert.equal(r.action, "batch", text);
    assert.equal(r.requests.length, 2);
    assert.equal(r.requests[0].kind, "tree");
    assert.equal(r.requests[1].position, "auto-tree");
  }
  for (const text of [
    "不要画圣诞树然后写上Hello",
    "画圣诞树然后点击付款",
    "能画圣诞树然后写上Hello吗",
    "画圣诞树然后写中文字你好",
  ])
    assert.equal(command(text), null, text);
  assert.equal(command('写字母 "A+draw"').action, "art");
});
test("tree and lettering share one animation transaction and a targeted clear keeps the other", (t) => {
  const f = fixture();
  t.after(() => f.ink.close());
  const r = resolveLetteringRequest(command("画圣诞树然后写上Merry Christmas"));
  f.ink.apply(r, 17);
  assert(f.ink.strokes.some((s) => s.artKind === "tree"));
  assert(f.ink.strokes.some((s) => s.artKind === "letters"));
  assert.equal(new Set(f.ink.strokes.map((s) => s.group)).size, 1);
  assert(
    validScene({
      ...bounds,
      revision: f.ink.revision,
      strokes: f.ink.strokes,
      play: f.ink.play,
    }),
  );
  const win = f.created[0];
  win.webContents.emit("did-finish-load");
  assert.equal(f.ack(win), true);
  assert.equal(f.finish(win), true);
  f.ink.apply({ action: "clear", kind: "tree" }, 18);
  assert(f.ink.strokes.length > 0);
  assert(f.ink.strokes.every((s) => s.artKind === "letters"));
  f.ink.apply({ action: "clear" }, 19);
  assert.equal(f.ink.strokes.length, 0);
});
test("cancelling a compound drawing fences its entire pending scene", (t) => {
  const f = fixture();
  t.after(() => f.ink.close());
  f.ink.apply(command("画圣诞树然后写上Hello"), 18);
  const revision = f.ink.revision;
  assert.equal(f.ink.cancelPending(), true);
  assert.equal(f.ink.strokes.length, 0);
  const win = f.created[0];
  win.webContents.emit("did-finish-load");
  assert.equal(f.ack(win, revision), false);
});

test("tree and arbitrary lettering use darker colors and visibly thicker strokes", () => {
  const { artwork } = require("../app/ink-art");
  const { colors } = require("../app/screen-ink");
  assert.equal(colors.red, "#a81232");
  assert.equal(colors.green, "#0a5639");
  const tree = artwork({ kind: "tree" }, bounds);
  assert(tree.every((s) => s.width >= 4.5 && s.width <= 10));
  assert(tree.filter((s) => s.color === "red").every((s) => s.width >= 7.5));
  for (const text of ["Merry Christmas", "AnyDive", "ABC xyz 2026"]) {
    const letters = artwork({ kind: "letters", text }, bounds);
    assert(letters.every((s) => s.width === 6 && s.color === "red"));
  }
});

test("compound layout reserves space below the tree, including portrait and negative-origin displays", () => {
  const { inkBox } = require("../app/ink-layout");
  for (const b of [{ x: -800, y: 30, width: 800, height: 1200 }, bounds]) {
    const f = fixture();
    f.display({ id: 2, bounds: b, scaleFactor: 2 });
    f.ink.apply(command("画圣诞树然后写 Merry Christmas"), 1);
    const tree = inkBox(
      f.ink.strokes.filter((s) => s.artKind === "tree"),
      b,
    );
    const letters = inkBox(
      f.ink.strokes.filter((s) => s.artKind === "letters"),
      b,
    );
    assert(letters.y >= tree.y + tree.height - 12);
    assert(letters.x >= 0 && letters.x + letters.width <= b.width);
    assert(letters.y + letters.height <= b.height);
    f.ink.close();
  }
});

test("a warm ink window stays invisible and does not advance a goal or replay empty ink", () => {
  const f = fixture();
  f.ink.prepare();
  f.ink.prepare();
  assert.equal(f.created.length, 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  assert.equal(w.visible, false);
  assert.equal(f.ink.revision, 0);
  assert.equal(w.sent.length, 0);
  assert.equal(f.reports.length, 0);
  assert.deepEqual(f.ink.snapshot(), {
    revision: 0,
    drawing: false,
    coordinateSpace: "display-local-logical",
    display: { id: 1, width: 1200, height: 800 },
    pieces: [],
  });
  f.ink.apply(command("画圣诞树"), 1);
  assert.equal(f.created.length, 1);
  assert.equal(f.ink.ready, true);
  assert.equal(w.sent.at(-1)[0], "ink");
  assert.equal(f.ack(w), true);
  assert(w.visible);
  const piece = f.ink.snapshot().pieces[0];
  assert.equal(piece.id, "1:0");
  assert.equal(piece.kind, "tree");
  assert.equal(piece.complete, false);
  assert(piece.bounds.width > 0 && piece.bounds.height > 0);
  f.finish(w);
  assert.equal(f.ink.snapshot().pieces[0].complete, true);
  f.ink.close();
});
test("adding a caption preserves tree size/strokes and keeps the tree until after lettering completes", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture({ lifetime: () => 10000 });
  f.ink.apply(command("画圣诞树"), 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  const tree = structuredClone(f.ink.strokes);
  t.mock.timers.tick(8000);
  f.ink.apply(command("写 Merry Christmas"), 2);
  f.ack(w);
  assert.deepEqual(
    f.ink.strokes.filter((s) => s.artKind === "tree"),
    tree,
  );
  assert(
    f.ink.play.every(
      (id) => f.ink.strokes.find((s) => s.id === id).artKind === "letters",
    ),
  );
  t.mock.timers.tick(2300);
  f.finish(w);
  assert.equal(
    w.sent.some((r) => r[0] === "inkFade"),
    false,
  );
  t.mock.timers.tick(9999);
  assert(f.ink.strokes.some((s) => s.artKind === "tree"));
  t.mock.timers.tick(1);
  t.mock.timers.tick(450);
  assert.equal(f.ink.strokes.length, 0);
  f.ink.close();
});
test("tree+greeting keeps a large tree, one-line caption, and a bounded lively animation", () => {
  const { inkBox } = require("../app/ink-layout");
  const { timeline } = require("../app/screen-ink");
  for (const b of [
    bounds,
    { x: 0, y: 0, width: 1920, height: 1080 },
    { x: -900, y: 0, width: 900, height: 1440 },
  ]) {
    const single = fixture();
    single.display({ id: 1, bounds: b, scaleFactor: 2 });
    single.ink.apply({ action: "art", kind: "tree", position: "center" }, 1);
    const before = inkBox(single.ink.strokes, b);
    const f = fixture();
    f.display({ id: 1, bounds: b, scaleFactor: 2 });
    f.ink.apply(command("画圣诞树然后写 Merry Christmas"), 1);
    const tree = inkBox(
      f.ink.strokes.filter((s) => s.artKind === "tree"),
      b,
    );
    assert(
      tree.height >= before.height * 0.98,
      JSON.stringify({ tree, before }),
    );
    const rows = timeline(f.ink.strokes, f.ink.play);
    const letter = f.ink.strokes.find((s) => s.artKind === "letters");
    assert(rows.find((r) => r.id === letter.id).start < 4500);
    assert(rows.at(-1).end < 7000, rows.at(-1).end);
    f.ink.close();
    single.ink.close();
  }
});

test("original model paths and Chinese text commit as one validated overlay transaction", () => {
  const f = fixture();
  const request = require("../app/screen-ink-tool").intent({
    requests: [
      {
        action: "paths",
        strokes: [
          {
            color: "red",
            width: 6,
            durationMs: 240,
            path: [
              { op: "M", points: [300, 200] },
              { op: "Q", points: [500, 100, 700, 200] },
            ],
          },
        ],
      },
      { action: "art", kind: "letters", text: "你好" },
    ],
  });
  f.ink.apply(resolveLetteringRequest(request), 1);
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  assert(f.ack(w));
  assert(f.ink.strokes.some((s) => s.artKind === "letters"));
  assert(f.ink.strokes.some((s) => !s.artKind && s.shape === "path"));
  assert(f.finish(w));
  f.ink.close();
});

test("semantic lettering correction atomically replaces only its piece, keeps the tree and revokes stale targets", () => {
  const f = fixture();
  f.ink.apply(
    {
      action: "batch",
      requests: [
        { action: "art", kind: "tree" },
        { action: "art", kind: "letters", text: "ANY DAD" },
      ],
    },
    1,
  );
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  const tree = structuredClone(
    f.ink.strokes.filter((s) => s.artKind === "tree"),
  );
  const snapshot = f.ink.snapshot();
  const letters = snapshot.pieces.find((p) => p.kind === "letters");
  assert.equal(letters.text, "ANY DAD");
  const replace = { id: letters.id, revision: snapshot.revision };
  const correction = {
    action: "art",
    kind: "letters",
    text: "ANYDIVE",
    replace,
  };
  const before = structuredClone(f.ink.strokes);
  assert.throws(() => f.ink.apply({ ...correction, text: "" }, 2));
  assert.deepEqual(f.ink.strokes, before);
  f.ink.apply(correction, 2);
  assert.deepEqual(
    f.ink.strokes.filter((s) => s.artKind === "tree"),
    tree,
  );
  assert(!f.ink.strokes.some((s) => s.pieceId === letters.id));
  assert.equal(
    f.ink.snapshot().pieces.find((p) => p.kind === "letters").text,
    "ANYDIVE",
  );
  assert.throws(() => f.ink.apply(correction, 3), /lettering changed/);
  f.ack(w);
  f.finish(w);
  const next = f.ink.snapshot();
  f.display({ id: 2, bounds, scaleFactor: 2 });
  assert.throws(
    () =>
      f.ink.apply(
        {
          ...correction,
          replace: {
            revision: next.revision,
            id: next.pieces.find((p) => p.kind === "letters").id,
          },
        },
        3,
      ),
    /lettering changed/,
  );
  f.ink.close();
  assert.equal(f.ink.pieceMetadata.size, 0);
});

test("shared ink occupancy positions lettering below a completed arbitrary path and fences expired anchors", () => {
  const f = fixture();
  const { intent } = require("../app/screen-ink-tool");
  const { inkBox } = require("../app/ink-layout");
  f.ink.apply(
    intent({
      requests: [
        {
          action: "paths",
          strokes: [
            {
              color: "red",
              width: 6,
              durationMs: 240,
              path: [
                { op: "M", points: [300, 200] },
                { op: "L", points: [700, 550] },
              ],
            },
          ],
        },
      ],
    }),
    1,
  );
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  const before = structuredClone(f.ink.strokes),
    state = f.ink.snapshot();
  const anchor = state.pieces[0];
  assert(anchor.bounds);
  assert(anchor.complete);
  const letters = intent({
    requests: [
      {
        action: "art",
        kind: "letters",
        text: "LION",
        position: "below-object",
        anchor: anchor.id,
        strokes: [],
      },
    ],
  });
  f.ink.apply(letters, 2);
  const placed = inkBox(
    f.ink.strokes.filter((s) => s.artKind === "letters"),
    bounds,
  );
  assert(placed.y >= anchor.bounds.y + anchor.bounds.height - 12);
  assert.deepEqual(
    f.ink.strokes.filter((s) => s.pieceId === anchor.id),
    before,
  );
  assert(f.ink.relatedGroups.includes(before[0].group));
  f.ack(w);
  f.finish(w);
  f.ink.clear();
  const revision = f.ink.revision;
  assert.throws(() => f.ink.apply(letters, 3), /no longer visible/);
  assert.equal(f.ink.revision, revision);
  assert.equal(f.ink.strokes.length, 0);
  f.ink.close();
});

test("two objects are one non-overlapping scene; next right-of-object request uses the exact receipt and preserves prior ink", () => {
  const f = fixture();
  const token = { owner: true, scope: "desktop" };
  f.ink.apply(
    {
      action: "batch",
      requests: [
        { action: "art", kind: "heart" },
        { action: "art", kind: "tree" },
      ],
    },
    token,
  );
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  const { intersect } = require("../app/ink-layout");
  const pieces = f.ink.snapshot({ history: true }).pieces;
  assert.equal(pieces.length, 2);
  assert.equal(intersect(pieces[0].bounds, pieces[1].bounds), null);
  const old = structuredClone(f.ink.strokes);
  f.ink.apply(
    {
      action: "art",
      kind: "heart",
      position: "below-object",
      anchor: pieces[0].id,
    },
    token,
  );
  f.ack(w);
  f.finish(w);
  assert.deepEqual(f.ink.strokes.slice(0, old.length), old);
  const next = f.ink.snapshot().pieces.at(-1);
  assert(next.bounds.y >= pieces[0].bounds.y + pieces[0].bounds.height - 1);
  const before = f.ink.revision;
  assert.throws(
    () =>
      f.ink.apply(
        {
          action: "art",
          kind: "heart",
          position: "right-of-object",
          anchor: "99:0",
        },
        token,
      ),
    /no longer visible/,
  );
  assert.equal(f.ink.revision, before);
  f.ink.close();
});

test("custom object name and measured bounds survive fade as history, not a usable anchor", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture({ lifetime: () => 1000 });
  f.ink.apply(
    {
      action: "paths",
      label: "狮子",
      strokes: [
        {
          shape: "path",
          color: "red",
          width: 5,
          durationMs: 120,
          path: [
            ["M", 100, 100],
            ["L", 400, 400],
          ],
        },
      ],
    },
    { owner: true, scope: "desktop" },
  );
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  f.finish(w);
  const receipt = f.reports.at(-1)[2];
  assert.equal(receipt.pieces[0].label, "狮子");
  t.mock.timers.tick(1600);
  t.mock.timers.tick(500);
  const state = f.ink.snapshot({ history: true });
  assert.equal(state.pieces.length, 0);
  assert.equal(state.recent[0].label, "狮子");
  assert.deepEqual(state.recent[0].bounds, receipt.pieces[0].bounds);
  assert.equal(state.recent[0].visible, false);
  assert.equal(state.recent[0].id, undefined);
  assert.equal(
    f.ink.snapshot({ history: true, scope: "call" }).recent.length,
    0,
  );
  f.ink.close();
});

test("draw receipt waits for renderer completion, cancellation fences old receipt, and invalid batch changes nothing", async () => {
  const f = fixture();
  const token = { owner: true };
  const abort = new AbortController();
  let completed = false;
  const result = f.ink
    .applyAndWait({ action: "art", kind: "heart" }, token, abort.signal)
    .then((r) => {
      completed = true;
      return r;
    });
  const w = f.created[0];
  w.webContents.emit("did-finish-load");
  f.ack(w);
  await Promise.resolve();
  assert.equal(completed, false);
  f.finish(w);
  assert.equal((await result).result, "drawn");
  const before = structuredClone(f.ink.strokes);
  await assert.rejects(
    f.ink.applyAndWait(
      {
        action: "batch",
        requests: [
          { action: "art", kind: "tree" },
          { action: "art", kind: "invalid" },
        ],
      },
      {},
      abort.signal,
    ),
  );
  assert.deepEqual(f.ink.strokes, before);
  const another = new AbortController();
  const stale = f.ink.applyAndWait(
    { action: "art", kind: "letters", text: "AB" },
    {},
    another.signal,
  );
  another.abort();
  await assert.rejects(stale, { name: "AbortError" });
  assert.equal(f.ink.waiters.size, 0);
  f.ink.close();
});

test("one utterance draws a rabbit then another object on its right without inventing a live anchor", () => {
  const { intent } = require("../app/screen-ink-tool");
  const f = fixture();
  const request = intent({
    requests: [
      {
        action: "paths",
        label: "兔子",
        strokes: [
          {
            color: "red",
            width: 5,
            durationMs: 180,
            path: [
              { op: "M", points: [150, 150] },
              { op: "L", points: [450, 450] },
            ],
          },
        ],
      },
      {
        action: "art",
        kind: "heart",
        position: "right-of-object",
        anchor: "request:0",
      },
    ],
  });
  f.ink.apply(request, { owner: true, scope: "desktop" });
  const pieces = f.ink.snapshot().pieces;
  assert.equal(pieces.length, 2);
  assert(pieces[1].bounds.x >= pieces[0].bounds.x + pieces[0].bounds.width - 1);
  assert.throws(() =>
    intent({
      requests: [
        {
          action: "art",
          kind: "heart",
          position: "right-of-object",
          anchor: "request:1",
        },
        {
          action: "paths",
          label: "兔子",
          strokes: [
            {
              color: "red",
              width: 5,
              durationMs: 180,
              path: [
                { op: "M", points: [150, 150] },
                { op: "L", points: [450, 450] },
              ],
            },
          ],
        },
      ],
    }),
  );
  f.ink.close();
});
