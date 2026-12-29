const test = require("node:test");
const assert = require("node:assert/strict");
const { History } = require("../app/input-history");

test("text and final microphone messages share chronological recall, not notices or partials", () => {
  const history = new History();
  assert.equal(history.move(-1, "draft"), undefined);
  history.record("打开新闻");
  history.caption({ text: "圈出", final: false, source: "microphone" });
  history.caption({ text: "恢复收音，请重说", final: true });
  history.caption({ text: "广告", final: true, source: "system-audio" });
  history.caption({ text: "圈出这个标题", final: true, source: "microphone" });
  history.record("   ");
  history.record({ text: "not a message" });
  assert.deepEqual(history.rows, ["打开新闻", "圈出这个标题"]);
  assert.equal(history.move(1, "草稿"), undefined);
  assert.equal(history.move(-1, " 草稿 "), "圈出这个标题");
  assert.equal(history.move(-1, "圈出这个标题"), "打开新闻");
  assert.equal(history.move(-1, "打开新闻"), "打开新闻");
  assert.equal(history.move(1, "打开新闻"), "圈出这个标题");
  assert.equal(history.move(1, "圈出这个标题"), " 草稿 ");
  assert.equal(history.move(1, " 草稿 "), undefined);
});

test("editing a recalled message preserves both the source record and the unsent draft", () => {
  const history = new History();
  history.record("first");
  history.record("second");
  assert.equal(history.move(-1, "my draft"), "second");
  assert.equal(history.move(-1, "edited second"), "first");
  assert.equal(history.move(1, "first"), "edited second");
  assert.equal(history.move(1, "edited second"), "my draft");
  assert.deepEqual(history.rows, ["first", "second"]);
  assert.equal(history.move(-1, "my draft"), "second");
  history.record("submitted correction");
  history.reset();
  assert.equal(history.move(-1, ""), "submitted correction");
  assert.equal(history.move(1, "submitted correction"), "");
});

test("an ASR final during browsing cannot steal the draft or shift the selected history entry", () => {
  const history = new History();
  history.record("text");
  assert.equal(history.move(-1, "draft"), "text");
  history.caption({ text: "voice", final: true, source: "microphone" });
  assert.equal(history.move(1, "text"), "draft");
  assert.equal(history.move(-1, "draft"), "voice");
  assert.equal(history.move(-1, "voice"), "text");
});

test("session recall is bounded by entry count and text size without partial messages", () => {
  const history = new History();
  for (let i = 0; i < 110; i++) history.record(String(i));
  assert.equal(history.rows.length, 100);
  assert.equal(history.rows[0], "10");
  history.record("109");
  assert.equal(history.rows.length, 100);
  history.record("a".repeat(60000));
  history.record("b".repeat(60000));
  assert.deepEqual(history.rows, ["b".repeat(60000)]);
  assert.equal(history.characters, 60000);
  history.record("c".repeat(100001));
  assert.equal(history.rows.length, 1);
});
