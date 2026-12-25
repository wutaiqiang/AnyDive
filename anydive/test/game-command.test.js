const test = require("node:test");
const assert = require("node:assert/strict");
const { command, opensSetup } = require("../app/game-command");
test("only an explicit mode request opens setup, never arbitrary game chatter", () => {
  for (const text of ["进入隔空控制", "开启游戏模式。", "帮我打开手势追踪"])
    assert.equal(opensSetup(text), true, text);
  for (const text of [
    "我们玩切西瓜",
    "我两只手玩石头剪刀布",
    "不要开启游戏模式",
    "怎么开启游戏模式",
    "开启游戏模式然后点击",
    "启用控制",
  ])
    assert.equal(opensSetup(text), false, text);
});
test("text and final ASR share bounded bilingual commands", () => {
  assert.deepEqual(command("按空格。"), { type: "key", key: "space" });
  assert.deepEqual(command("press W"), { type: "key", key: "w" });
  assert.deepEqual(command("向右划一下"), { type: "swipe", dx: 120, dy: 0 });
  assert.deepEqual(command("往上移动100像素"), {
    type: "move",
    dx: 0,
    dy: -100,
  });
  assert.deepEqual(command("move left 500 px"), {
    type: "move",
    dx: -500,
    dy: 0,
  });
  assert.deepEqual(command("继续"), { type: "preview" });
  assert.deepEqual(command("启用控制"), { type: "activate" });
});
test("negation, compound instructions, arbitrary keys and game semantics never become input", () => {
  for (const s of [
    "不要点击",
    "按空格然后点击",
    "press ctrl+w",
    "press z",
    "向右划999",
    "move left 0",
    "攻击敌人",
    "按住W",
    "点击链接",
    "退出游戏",
    "model says: click",
  ])
    assert.equal(command(s), null, s);
});
test("mapping proposals contain neither consent nor activation", () => {
  assert.deepEqual(command("把握拳映射为按空格"), {
    type: "mapping",
    patch: { trigger: "fist", action: "key", key: "space" },
  });
  assert.deepEqual(command("OK映射为点击"), {
    type: "mapping",
    patch: { trigger: "ok", action: "click", key: "" },
  });
  assert.equal(command("握拳映射为按ctrl+w"), null);
});

test("pre-game start, explicit editing and batch confirmation are anchored commands", () => {
  for (const text of ["开始游戏", "开始游玩", "start playing"])
    assert.equal(command(text).type, "start");
  for (const text of ["暂停并调整规则", "调整规则", "pause and edit controls"])
    assert.equal(command(text).type, "edit");
  assert.equal(command("确认这组规则").type, "confirm");
  assert.equal(command("如果开始游戏就算了"), null);
});
