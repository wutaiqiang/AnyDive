const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  ReplyCaptionWindow,
  shortReply,
} = require("../app/reply-caption-window");
function fixture(options = {}) {
  let enabled = true,
    created = 0;
  const calls = [];
  const webContents = new EventEmitter();
  webContents.send = (...args) => calls.push(["send", ...args]);
  const window = {
    webContents,
    isDestroyed: () => false,
    setIgnoreMouseEvents: (v) => calls.push(["ignore", v]),
    setContentProtection: (v) => calls.push(["protect", v]),
    setBounds: (v) => calls.push(["bounds", v]),
    showInactive: () => calls.push(["show"]),
    hide: () => calls.push(["hide"]),
    close: () => calls.push(["close"]),
  };
  const caption = new ReplyCaptionWindow({
    createWindow: () => {
      created++;
      return window;
    },
    area: () => ({ x: -1440, y: 20, width: 1440, height: 880 }),
    enabled: () => enabled,
    ...options,
  });
  return {
    caption,
    calls,
    webContents,
    created: () => created,
    enable: (v) => {
      enabled = v;
    },
  };
}
test("collapsed text has its own click-through, unfocused window on the selected display", () => {
  const f = fixture();
  f.caption.show("简短回答。");
  assert.equal(f.created(), 1);
  assert(f.calls.some((v) => v[0] === "ignore" && v[1] === true));
  assert(f.calls.some((v) => v[0] === "protect" && v[1] === true));
  assert(!f.calls.some((v) => v[0] === "show"));
  f.webContents.emit("did-finish-load");
  assert.deepEqual(
    f.calls.find((v) => v[0] === "send"),
    ["send", "replyCaption", { text: "简短回答。", id: "reply-1" }],
  );
  const b = f.calls.find((v) => v[0] === "bounds")[1];
  assert(b.x >= -1440 && b.x + b.width <= 0);
  assert(f.calls.some((v) => v[0] === "show"));
  f.caption.close();
});
test("new answer replaces pending text; clearing rejects late renderer load", () => {
  const f = fixture();
  f.caption.show("旧回答");
  f.caption.show("新回答");
  f.webContents.emit("did-finish-load");
  assert.equal(f.calls.filter((v) => v[0] === "send").at(-1)[2].text, "新回答");
  f.caption.clear();
  f.caption.publish();
  assert.equal(f.calls.at(-1)[0], "hide");
  f.caption.close();
});
test("expanded panel does not create an overlay and old text expires instead of reappearing later", async () => {
  const f = fixture({ lifetime: 5 });
  f.enable(false);
  f.caption.show("答");
  assert.equal(f.created(), 0);
  await new Promise((resolve) => setTimeout(resolve, 125));
  assert.equal(f.caption.text, "");
  f.enable(true);
  f.caption.publish();
  assert.equal(f.created(), 0);
  f.caption.close();
});
test("long output is bounded as Unicode text; HTML is never interpreted", () => {
  const text = shortReply("😀".repeat(150));
  assert.equal(Array.from(text).length, 150);
  assert(!text.endsWith("…"));
  assert.equal(shortReply({ text: "not a reply" }), "");
  assert(shortReply("a".repeat(14000)).length <= 12000);
  assert.equal(shortReply("<script>x</script>"), "<script>x</script>");
});

test("text captions stream independently, bound update rate and reject late cancelled chunks", async () => {
  const { ReplyCaptionStream } = require("../app/reply-caption-stream");
  const output = [];
  const stream = new ReplyCaptionStream({
    interval: 1,
    show: (text, options) => output.push(shortReply(text, options)),
    clear: () => output.push("clear"),
  });
  const ctrl = new AbortController(),
    token = { signal: ctrl.signal };
  stream.push("第一个", token);
  stream.push("最新一句", token);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(output, ["最新一句"]);
  ctrl.abort();
  assert.equal(stream.push("迟到的旧答案", token), false);
  assert.equal(output.at(-1), "clear");
  const next = { signal: new AbortController().signal };
  stream.push("第二轮", next);
  stream.finish("第二轮完整回答", next);
  stream.cancel(token);
  assert.equal(output.at(-1), "第二轮完整回答");
  stream.cancel(next);
  assert.equal(output.at(-1), "clear");
  assert.equal(stream.push("晚到的片段", next), false);
  assert(
    shortReply("a".repeat(120) + "最新内容", { tail: true }).endsWith(
      "最新内容",
    ),
  );
});

test("model completion cannot rewind captions while audio drains; old lanes cannot advance the new reply", () => {
  const { ReplyCaptionStream } = require("../app/reply-caption-stream");
  const shown = [];
  const stream = new ReplyCaptionStream({
    show: (text, options) => shown.push({ text, ...options }),
    clear: () => shown.push({ cleared: true }),
  });
  const ctrl = new AbortController(),
    token = { signal: ctrl.signal };
  stream.push("第一句。第二句。", token);
  stream.expectSpeech(token);
  stream.progress(4, token);
  const id = shown.at(-1).id;
  stream.finish("第一句。第二句。第三句。", token);
  assert.equal(shown.at(-1).id, id);
  assert.equal(shown.at(-1).mode, "speech");
  assert.equal(shown.at(-1).progressEnd, 4);
  assert.equal(stream.progress(8, token), true);
  assert.equal(shown.at(-1).progressStart, 4);
  assert.equal(stream.push("late model delta", token), false);
  ctrl.abort();
  assert.equal(shown.at(-1).cleared, true);
  const next = {};
  stream.push("纯文字，关闭音频也能看。", next);
  stream.finish("纯文字，关闭音频也能看。", next);
  assert.equal(shown.at(-1).mode, "text");
  const count = shown.length;
  stream.progress(20, token);
  stream.speechEnded(token);
  stream.cancel(token);
  assert.equal(shown.length, count);
  stream.cancel();
});

test("caption display duration accommodates text-only reading and clear invalidates renderer progress", () => {
  const f = fixture();
  const text = "要完整滚动的文字。".repeat(60);
  f.caption.show(text, { id: 19, mode: "text", complete: true });
  f.webContents.emit("did-finish-load");
  assert.equal(f.calls.filter((v) => v[0] === "send").at(-1)[2].text, text);
  f.caption.clear();
  const cleared = f.calls.filter((v) => v[0] === "send").at(-1)[2];
  assert.equal(cleared.text, "");
  assert.notEqual(cleared.id, 19);
  f.caption.close();
});
