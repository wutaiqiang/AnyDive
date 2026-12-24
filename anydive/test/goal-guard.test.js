const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("../app/pilot/dsl");
const {
  simpleGoal,
  plannedRepeat,
  recordCompleted,
  createLedger,
  goalAchieved,
} = require("../app/pilot/goal-guard");

test("only single unambiguous goals use local completion checks", () => {
  assert.deepEqual(simpleGoal("打开小红书"), {
    kind: "open",
    target: "小红书",
  });
  assert.deepEqual(simpleGoal("切换到微信"), {
    kind: "open",
    target: "微信",
  });
  assert.deepEqual(simpleGoal("关闭这个网页"), { kind: "close" });
  assert.deepEqual(simpleGoal("刷新一下"), { kind: "reload" });
  assert.equal(simpleGoal("打开浏览器 打开谷歌学术界面"), null);
  assert.equal(simpleGoal("关闭这个网页然后打开微信"), null);
  assert.equal(simpleGoal("关闭所有标签页"), null);
  assert.equal(simpleGoal("整理页面\nUser update: 打开小红书"), null);
});

test("simple open and close goals stop after their action completes", () => {
  const open = parse("open 小红书");
  assert.deepEqual(goalAchieved("打开小红书", open, { completed: 1 }), {
    kind: "open",
    target: "小红书",
  });
  const close = parse("hotkey cmd+w");
  assert.deepEqual(goalAchieved("关闭这个网页", close, { completed: 1 }), {
    kind: "close",
  });
  assert.equal(
    goalAchieved("关闭这个网页", close, { completed: 1, error: "failed" }),
    null,
  );
});

test("repeated close and reload shortcuts are blocked unless the goal asks for all", () => {
  const ledger = createLedger();
  const close = parse("hotkey cmd+w");
  assert.equal(plannedRepeat(close, ledger, "整理当前页面"), null);
  recordCompleted(close, { completed: 1 }, ledger);
  const firstRepeat = plannedRepeat(close, ledger, "整理当前页面");
  assert.equal(firstRepeat.replan, true);
  assert.equal(firstRepeat.pause, false);
  const secondRepeat = plannedRepeat(close, ledger, "整理当前页面");
  assert.equal(secondRepeat.pause, true);
  const allLedger = createLedger();
  recordCompleted(close, { completed: 1 }, allLedger);
  assert.equal(plannedRepeat(close, allLedger, "关闭所有标签页"), null);

  const reload = parse("hotkey cmd+r");
  const reloadLedger = createLedger();
  recordCompleted(reload, { completed: 1 }, reloadLedger);
  assert.equal(plannedRepeat(reload, reloadLedger, "刷新页面").kind, "reload");
});
