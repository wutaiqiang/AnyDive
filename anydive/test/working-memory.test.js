const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("../app/pilot/dsl");
const { WorkingMemory, describeStep } = require("../app/pilot/working-memory");

test("step descriptors keep visible targets and hide typed text", () => {
  const steps = parse(
    'click 120,340\ntype "secret password"\nhotkey cmd+a\nscroll -120\nobserve 300',
  );
  assert.deepEqual(steps.map(describeStep), [
    "click 120,340",
    "type [15 chars]",
    "hotkey meta+a",
    "scroll -120",
    "observe 250",
  ]);
  assert(!steps.map(describeStep).join(" ").includes("secret"));
});

test("goal updates are kept separately and deduplicated", () => {
  const memory = new WorkingMemory();
  memory.start("打开设置");
  memory.updateGoal("打开设置");
  memory.updateGoal("改成深色模式");
  memory.updateGoal("改成深色模式");
  const context = memory.context([]);
  assert.deepEqual(context.goal, {
    original: "打开设置",
    updates: ["改成深色模式"],
  });
  assert.equal(context.steps, undefined);
});

test("observe records whether the next frame changed after a batch", () => {
  const memory = new WorkingMemory();
  memory.observe("frame-a");
  const receipt = { frame: 1, completed: 1, requested: 1 };
  memory.record({ steps: parse("click 10,20"), receipt });
  assert.equal(memory.context([]).screenChanged, undefined);
  assert.equal(memory.observe("frame-b"), true);
  assert.equal(receipt.changed, true);
  const context = memory.context([]);
  assert.equal(context.screenChanged, true);
  assert.equal(context.steps[0].changed, true);
  assert.equal(memory.observe("frame-b"), false);
  assert.equal(receipt.changed, true);
});

test("long runs fold into summaries while important steps stay as milestones", () => {
  const memory = new WorkingMemory({ maxEntries: 6, maxSummary: 4 });
  memory.start("scroll through the article");
  let frame = 0;
  const record = (text) => {
    frame++;
    return memory.record({
      steps: parse(text),
      receipt: { frame, completed: 1, requested: 1 },
    });
  };
  record("scroll -120");
  record('type "hello world"');
  for (let i = 0; i < 10; i++) record("scroll -120");
  record("press enter");
  record('delete "old file"\npress enter');
  for (let i = 0; i < 6; i++) record("scroll -120");

  const context = memory.context([]);
  assert(context.summary.length);
  assert.equal(context.progress.completed, 20);
  assert.equal(context.progress.frame, 20);
  assert(
    context.milestones.some((row) => row.actions.includes("type [11 chars]")),
  );
  assert(
    context.milestones.some(
      (row) => row.deletion || row.actions.some((a) => a.includes("[delete]")),
    ),
  );
  assert(context.summary.some((row) => row.actions.includes("scroll -120")));
  assert(!JSON.stringify(context).includes("hello world"));
  assert(!JSON.stringify(context).includes("old file"));
});

test("context skips steps already present in history without dropping summaries", () => {
  const memory = new WorkingMemory({ maxEntries: 8 });
  memory.start("browse");
  for (let frame = 1; frame <= 14; frame++)
    memory.record({
      steps: parse("scroll -120"),
      receipt: { frame, completed: 1, requested: 1 },
    });
  const context = memory.context([9, 10, 11, 12, 13, 14]);
  assert(context.steps.every((row) => row.frame < 9 || row.frame > 14));
  assert(context.summary.length);
});

test("context stays within its character budget", () => {
  const memory = new WorkingMemory({ maxChars: 500, maxEntries: 50 });
  memory.start("x".repeat(400));
  for (let frame = 1; frame <= 40; frame++)
    memory.record({
      steps: parse("click " + frame * 10 + "," + frame * 10),
      receipt: { frame, completed: 1, requested: 1 },
    });
  const context = memory.context([]);
  assert(JSON.stringify(context).length <= 500);
});

test("snapshot and restore round trip the task memory", () => {
  const memory = new WorkingMemory({ maxEntries: 4 });
  memory.start("save the file");
  memory.updateGoal("use the desktop folder");
  memory.observe("frame-a");
  for (let frame = 1; frame <= 6; frame++)
    memory.record({
      steps: parse(frame === 2 ? 'type "draft"' : "scroll -120"),
      receipt: { frame, completed: 1, requested: 1 },
    });
  const snapshot = structuredClone(memory.snapshot());
  const restored = new WorkingMemory({ maxEntries: 4 });
  restored.restore(snapshot);
  assert.deepEqual(restored.context([]), memory.context([]));
  assert.equal(restored.observe("frame-b"), true);
});
