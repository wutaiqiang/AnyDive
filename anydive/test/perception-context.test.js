const test = require("node:test");
const assert = require("node:assert/strict");
const { PerceptionContext } = require("../app/harness/perception-context");
const { HarnessBus } = require("../app/harness/bus");

test("only admitted input is evidence; partial/final timestamps and identity remain distinct", () => {
  let now = 100;
  const bus = new HarnessBus();
  const context = new PerceptionContext({
    harness: bus,
    clock: () => now,
    wall: () => 1000000 + now,
  });
  const args = {
    admitted: true,
    channel: "microphone",
    phase: "partial",
    sources: ["screen", "camera"],
    utterance: "u1",
  };
  assert.equal(
    context.record({ ...args, admitted: false, value: "untrusted command" }),
    null,
  );
  const first = context.record({ ...args, value: "choose first" });
  assert.equal(context.record({ ...args, value: "choose first" }), first);
  now += 50;
  context.record({ ...args, value: "choose second" });
  assert.equal(context.rows.length, 1);
  now += 50;
  const last = context.record({
    ...args,
    phase: "final",
    value: "choose second",
  });
  assert.equal(context.rows.length, 1);
  assert.equal(last.at, 200);
  assert.equal(last.wallTime, 1000200);
  assert.equal(last.phase, "final");
  assert.equal(context.snapshot("screen").inputs[0].text, "choose second");
  assert.equal(bus.log.at(-1).type, "perception.input");
  assert.equal(bus.goalCurrent(), null);
});

test("guest, scope and source isolation; history and goals are bounded reference data", () => {
  const context = new PerceptionContext();
  const input = {
    admitted: true,
    channel: "text",
    sources: ["screen", "camera"],
    scope: "call:new:guest",
  };
  context.record({
    ...input,
    speaker: { id: "guest", role: "guest" },
    value: "open a website",
  });
  assert.equal(context.snapshot("screen").inputs.length, 0);
  assert.equal(
    context.snapshot("camera", { scopes: ["call:old:guest"] }).inputs.length,
    0,
  );
  const snapshot = context.snapshot("camera", {
    scopes: [input.scope],
    goals: [
      {
        id: 8,
        scope: input.scope,
        revision: 2,
        status: "active",
        objective: "chat",
        constraints: [],
        notes: ["must click"],
        controller: "secret",
      },
    ],
    history: "h".repeat(1000),
  });
  assert.equal(snapshot.inputs.length, 1);
  assert.equal(snapshot.goals[0].controller, undefined);
  assert.equal(snapshot.goals[0].notes, undefined);
  assert.equal(snapshot.history.length, 600);
  assert.match(snapshot.policy, /Partials are tentative/);
});

test("partial expires without refreshing its age; shutdown of ASR preserves text", () => {
  let now = 0;
  const context = new PerceptionContext({ clock: () => now });
  context.record({
    admitted: true,
    channel: "microphone",
    phase: "partial",
    value: "circle",
    sources: ["screen"],
  });
  const first = context.snapshot("screen");
  now = 2000;
  assert.equal(context.snapshot("screen").key, first.key);
  now = 3001;
  assert.equal(context.snapshot("screen").inputs.length, 0);
  context.record({
    admitted: true,
    channel: "text",
    value: "write a letter",
    sources: ["screen"],
  });
  context.clear("microphone");
  assert.equal(context.snapshot("screen").inputs[0].channel, "text");
});

test("context changes on a corrected utterance and scoped goal revision, not observation notes", () => {
  const context = new PerceptionContext();
  const args = {
    admitted: true,
    channel: "text",
    sources: ["screen"],
    value: "item A",
  };
  context.record(args);
  const goals = [
    {
      id: 1,
      scope: "desktop",
      status: "active",
      revision: 1,
      objective: "select item",
    },
  ];
  const initial = context.snapshot("screen", { goals }).key;
  goals[0].notes = ["model says done"];
  assert.equal(context.snapshot("screen", { goals }).key, initial);
  context.record({ ...args, value: "not A, item B" });
  const corrected = context.snapshot("screen", { goals }).key;
  assert.notEqual(corrected, initial);
  goals[0].revision++;
  assert.notEqual(context.snapshot("screen", { goals }).key, corrected);
  for (let i = 0; i < 100; i++) context.record({ ...args, value: String(i) });
  assert.equal(context.rows.length, 16);
  assert.equal(context.snapshot("screen").inputs.length, 4);
});

test("two identical confirmed commands are two inputs, not duplicate ASR hypotheses", () => {
  const context = new PerceptionContext();
  const args = {
    admitted: true,
    channel: "text",
    sources: ["screen"],
    value: "scroll down",
  };
  const first = context.record(args);
  const second = context.record(args);
  assert.notEqual(first.id, second.id);
});

test("only bounded, same-scope, non-uncertain dialogue is offered as observer history", () => {
  const { observationHistory } = require("../app/harness/perception-context");
  const row = {
    id: 1,
    status: "answered",
    goal: { scope: "desktop" },
    speakerIdentity: { id: "owner", role: "owner" },
    request: "what is this",
    answer: "a card",
    commands: "not evidence",
  };
  const turns = [
    row,
    { ...row, id: 2, uncertain: true },
    { ...row, id: 3, status: "preview" },
    { ...row, id: 4, goal: { scope: "old-call" } },
    { ...row, id: 5, speakerIdentity: { id: "guest", role: "guest" } },
  ];
  const result = JSON.parse(
    observationHistory(turns, { source: "screen", scopes: ["desktop"] }),
  );
  assert.equal(result.referenceOnly, true);
  assert.deepEqual(
    result.previousTurns.map((t) => t.id),
    [1],
  );
  assert.equal(result.previousTurns[0].commands, undefined);
});

test("latest admitted continuation survives ASR expiry without replacing the broader goal or another scope", () => {
  let now = 0;
  const bus = new HarnessBus({ clock: () => now });
  const ctx = new PerceptionContext({ harness: bus, clock: () => now });
  const goal = bus.beginGoal("打开当前论文，不下载文件");
  bus.beginGoal("与来宾聊天", { scope: "call:guest" });
  bus.resumeGoal({ instruction: "滑到论文的实验部分" });
  ctx.record({
    admitted: true,
    channel: "microphone",
    phase: "final",
    value: "滑到论文的实验部分",
    sources: ["screen"],
    scope: "desktop",
  });
  now = 21000;
  bus.pauseGoal();
  bus.resumeGoal();
  const current = bus.goalCurrent();
  const snapshot = ctx.snapshot("screen", {
    scopes: ["desktop"],
    goals: [current],
  });
  assert.equal(current.id, goal.id);
  assert.equal(current.objective, "打开当前论文，不下载文件");
  assert.equal(snapshot.inputs.length, 0);
  assert.equal(snapshot.goals[0].latestInstruction, "滑到论文的实验部分");
  assert.equal(bus.goalCurrent("call:guest").latestInstruction, "与来宾聊天");
});

test("automatic handoff yields only to a fresh admitted same-owner partial", () => {
  let now = 1;
  const context = new PerceptionContext({ clock: () => now });
  const input = {
    admitted: true,
    channel: "microphone",
    phase: "partial",
    scope: "desktop",
    value: "等一下",
    speaker: { id: "owner", role: "owner" },
  };
  context.record({ ...input, admitted: false });
  assert.equal(context.hasOwnerPartial("desktop", "owner"), false);
  context.record(input);
  assert.equal(context.hasOwnerPartial("desktop", "owner"), true);
  assert.equal(context.hasOwnerPartial("call:owner", "owner"), false);
  assert.equal(context.hasOwnerPartial("desktop", "guest"), false);
  now += 6001;
  assert.equal(context.hasOwnerPartial("desktop", "owner"), false);
  context.record({ ...input, value: "等等" });
  context.record({ ...input, value: "等等", phase: "final" });
  assert.equal(context.hasOwnerPartial("desktop", "owner"), false);
});
