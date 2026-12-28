const test = require("node:test");
const assert = require("node:assert/strict");
const { TargetPreflight } = require("../app/pilot/target-preflight");
const evidence = {
  x: 811,
  y: 576,
  box: [760, 550, 900, 600],
  label: "目标新闻",
  role: "navigation",
  confidence: 0.95,
  source: "consensus",
  targetVotes: 2,
};
const input = {
  image: "current-frame",
  goal: "打开目标新闻",
  taskContext: { dispatched: [], choices: [{ answer: "目标新闻" }] },
  commands: "click 800,570",
};
test("precheck is optional, one-use, frame/goal/progress-bound evidence, not an action plan", async () => {
  for (const change of [
    {},
    { image: "other-frame" },
    { goal: "另一条新闻" },
    { taskContext: { ...input.taskContext, choices: [] } },
    { commands: "click 200,570" },
    { commands: 'click 800,570\ntype "hello"' },
    { commands: "focusclick 800,570" },
    { commands: "double 800,570" },
    { commands: "scroll 300" },
    { commands: "delete\nclick 800,570" },
  ]) {
    const task = new TargetPreflight(async () => evidence, input);
    await task.response;
    task.close();
    assert.deepEqual(
      task.take({ ...input, ...change }),
      Object.keys(change).length ? null : evidence,
    );
    assert.equal(task.take(input), null);
  }
});
test("low-confidence, single-lane, action, container or out-of-box candidates never become early click evidence", async () => {
  for (const change of [
    { targetVotes: 1 },
    { confidence: 0.8 },
    { role: "action" },
    { label: "" },
    { source: "planner" },
    { box: [0, 0, 1000, 1000] },
    { box: [760, 550, 900, 600], x: 950 },
    { box: [760, NaN, 900, 600] },
  ]) {
    const task = new TargetPreflight(
      async () => ({ ...evidence, ...change }),
      input,
    );
    await task.response;
    task.close();
    assert.equal(task.take(input), null);
  }
});
test("planner never waits for a slow precheck; noncooperative late results and cancelled turns are discarded", async () => {
  const late = Promise.withResolvers();
  const task = new TargetPreflight(() => late.promise, input);
  assert.equal(task.take(input), null);
  task.close();
  late.resolve(evidence);
  await task.response;
  assert.equal(task.take(input), null);
  const cancelled = new AbortController();
  const ready = new TargetPreflight(async () => evidence, {
    ...input,
    signal: cancelled.signal,
  });
  await ready.response;
  cancelled.abort();
  ready.close();
  assert.equal(ready.take(input), null);
  const expired = new TargetPreflight(async () => evidence, input);
  await expired.response;
  expired.close();
  expired.started -= 6000;
  assert.equal(expired.take(input), null);
});

test("precheck shares the grounding hard budget instead of expiring before the real case's 1251 ms result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Promise.withResolvers();
  let signal;
  const task = new TargetPreflight((request) => {
    signal = request.signal;
    return pending.promise;
  }, input);
  await Promise.resolve();
  t.mock.timers.tick(1251);
  assert.equal(signal.aborted, false);
  pending.resolve(evidence);
  await task.response;
  task.close();
  assert.deepEqual(task.take(input), evidence);
});

test("early evidence cannot substitute a semantically different target in the same region", async () => {
  for (const target of ["目标新闻", "Other overlapping control"]) {
    const task = new TargetPreflight(async () => evidence, input);
    await task.response;
    task.close();
    assert.deepEqual(
      task.take({
        ...input,
        commands: `target ${JSON.stringify(target)}\nclick 800,570`,
      }),
      target === "目标新闻" ? evidence : null,
    );
  }
});
