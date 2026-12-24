const { test } = require("node:test");
const assert = require("node:assert/strict");
const { GoalState, interpretGoalReply } = require("../app/pilot/goal-state");

test("goal state tracks start, modification, pause and completion", () => {
  let now = 100;
  const goal = new GoalState({ clock: () => now });
  goal.start("打开小红书");
  assert.equal(goal.status, "active");
  assert.equal(goal.revision, 1);
  // Nothing actionable means the checkpoint stays free of goal boilerplate.
  assert.equal(goal.context(), null);
  now = 200;
  goal.pause();
  assert.equal(goal.status, "paused");
  assert.equal(goal.pausedAt, 200);
  assert.equal(goal.isFreshPause(200 + 1000), true);
  assert.equal(goal.isFreshPause(200 + 200000), false);
  now = 300;
  goal.modify("打开小红书\nUser update: 搜索咖啡");
  assert.equal(goal.status, "active");
  assert.equal(goal.revision, 2);
  assert.equal(goal.pausedAt, 0);
  goal.resume();
  assert.equal(goal.status, "active");
  goal.complete();
  assert.equal(goal.status, "completed");
  assert.ok(goal.endedAt > 0);
  goal.cancel();
  assert.equal(goal.status, "cancelled");
  assert.equal(goal.context(), null);
});

test("goal repairs stay in context until resolved", () => {
  const goal = new GoalState();
  goal.start("打开小红书");
  goal.repair({ expected: "小红书", actual: "微信", frame: 7 });
  assert.equal(goal.repair({ expected: "小红书", actual: "微信" }).resolved, false);
  const context = goal.context();
  assert.equal(context.repairs.length, 1);
  assert.equal(context.repairs[0].expected, "小红书");
  assert.equal(context.repairs[0].frame, 7);
  assert.equal(goal.resolveRepair(), true);
  assert.equal(goal.resolveRepair(), false);
  assert.equal(goal.context(), null);
});

test("goal snapshots survive a restore round trip", () => {
  let now = 10;
  const goal = new GoalState({ clock: () => now });
  goal.start("打开微信");
  goal.modify("打开微信\nUser update: 给张三发链接");
  goal.pause();
  goal.repair({ expected: "微信", actual: "备忘录", frame: 3 });
  const snapshot = goal.snapshot();
  const copy = new GoalState({ clock: () => now });
  copy.restore(snapshot);
  assert.equal(copy.status, "paused");
  assert.equal(copy.revision, 2);
  assert.equal(copy.objective, goal.objective);
  assert.equal(copy.repairs.length, 1);
  assert.equal(copy.context().repairs[0].actual, "备忘录");
  now = 500;
  copy.start("打开知乎");
  assert.equal(copy.id, 2);
  assert.equal(copy.repairs.length, 0);
});

test("spoken goal replies map to merge, stack, replace, continue and cancel", () => {
  for (const [reply, operation] of [
    ["合并到原任务", "merge"],
    ["1", "merge"],
    ["先做新任务，再回到原任务", "stack"],
    ["第二个", "stack"],
    ["先执行这个，做完再回去", "stack"],
    ["替换原任务", "new"],
    ["改为这个新任务", "new"],
    ["3", "new"],
    ["继续原任务", "continue"],
    ["继续", "continue"],
    ["4", "continue"],
    ["取消原任务", "cancel"],
    ["算了", "cancel"],
    ["打开知乎", "new-text"],
  ])
    assert.equal(interpretGoalReply(reply), operation, reply);
});
