const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { HarnessBus } = require("../app/harness/bus");
const { SceneWatch } = require("../app/scene-watch");
const { Conversation } = require("../app/pilot/conversation");
const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
function setup(t) {
  const harness = new HarnessBus(),
    store = new Conversation(),
    reports = [],
    samples = [];
  const scope = "call:4:owner";
  const intent = harness.intent("我两只手玩剪刀石头布，你告诉我谁赢了", {
    scope,
    source: "voice",
  });
  harness.beginGoal(intent.text, { scope, intent });
  const watch = new SceneWatch({
    harness,
    ended: (_why, c) => harness.cancelGoal("stopped", c.goalToken),
  });
  t.after(() => {
    watch.stop();
    store.clear();
  });
  const context = vm.createContext({
    harness,
    sceneWatch: watch,
    DOMException,
    callMode: true,
    cameraOn: true,
    visualRoute: () => "route-a",
    captionRoute: () => ({}),
    conversationFor: () => store,
    apiKey: () => "fixture-key",
    require: createRequire(require.resolve("../app/main")),
    diagnose: (...x) => reports.push(x),
    offerSceneFrame: () => samples.push(true),
  });
  const start = source.indexOf("function sceneObservationToken("),
    end = source.indexOf("function offerSceneFrame()", start);
  vm.runInContext(source.slice(start, end), context);
  return { context, harness, intent, watch, reports, samples, scope };
}

test("actual main subscription uses an independent Goal and cannot grant desktop authority or cancel foreground chat", (t) => {
  const f = setup(t),
    c = f.context;
  const token = c.sceneObservationToken(f.intent, { role: "owner" });
  const reply = c.controlSceneObservation(
    { action: "start", mode: "rps", objective: "每轮只报输赢" },
    f.intent.controller.signal,
    token,
  );
  assert.match(reply.message, /裁判已开启/);
  assert.equal(f.harness.goalCurrent(f.scope).status, "active");
  assert.equal(f.watch.goal.context.goalToken.scope, "call:observation:owner");
  assert.equal(f.watch.goal.mode, "rps");
  assert.equal(f.samples.length, 1);
  assert.equal(f.watch.goal.context.memory.store instanceof Conversation, true);
  assert.equal(f.harness.goalCurrent("desktop"), null);
});

test("actual main rejects guests, expired intents, changed sources and routes before starting or stopping another subscription", (t) => {
  for (const change of ["guest", "intent", "camera", "route", "call"]) {
    const f = setup(t),
      c = f.context;
    const token = c.sceneObservationToken(f.intent, {
      role: change === "guest" ? "guest" : "owner",
    });
    if (change === "intent")
      f.harness.intent("new instruction", { scope: f.scope });
    if (["camera", "call"].includes(change)) f.harness.invalidateSource(change);
    if (change === "route") c.visualRoute = () => "different";
    for (const action of ["start", "stop"])
      assert.throws(
        () =>
          c.controlSceneObservation(
            { action, mode: "rps", objective: "watch" },
            new AbortController().signal,
            token,
          ),
        { name: "AbortError" },
      );
    assert.equal(f.watch.goal, undefined);
    assert.equal(f.samples.length, 0);
  }
});

test("updating judge feedback replaces only the observation Goal and preserves marker-only intent", (t) => {
  const f = setup(t),
    c = f.context;
  const objective = "两只手玩石头剪刀布，每轮判断胜负";
  c.controlSceneObservation(
    { action: "start", mode: "rps", objective, feedback: "speech" },
    f.intent.controller.signal,
    c.sceneObservationToken(f.intent, { role: "owner" }),
  );
  const oldGoal = f.watch.goal.context.goalToken;
  const next = f.harness.intent("只框赢家", {
    scope: f.scope,
    source: "voice",
  });
  c.controlSceneObservation(
    { action: "start", mode: "rps", objective, feedback: "marker" },
    next.controller.signal,
    c.sceneObservationToken(next, { role: "owner" }),
  );
  assert.equal(f.watch.goal.context.feedback, "marker");
  assert.equal(f.watch.goal.objective, objective);
  assert.notEqual(f.watch.goal.context.goalToken.goalId, oldGoal.goalId);
  assert.equal(f.harness.intentCurrent(f.scope), next);
});
