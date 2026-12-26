const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { Conversation } = require("../app/pilot/conversation");
const { HarnessBus } = require("../app/harness/bus");
const owner = { id: "owner", role: "owner", name: "Owner" };
function fixture() {
  let now = 1000;
  const store = new Conversation({ now: () => now });
  const harness = new HarnessBus();
  harness.intent("在屏幕上写2027年新年快乐");
  harness.beginGoal("打开新闻");
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf("function beginInkGoal(");
  const end = source.indexOf("function screenDrawingContext(", start);
  const ctx = {
    harness,
    conversationFor: () => store,
    apiKey: () => "test-key",
    speakerDirectory: { owner: () => owner },
    mac: true,
    currentInkToken: (token) =>
      token.owner && harness.isCurrent(token.revision, token.scope),
    DOMException,
  };
  vm.runInNewContext(source.slice(start, end), ctx);
  return { ctx, harness, store, time: (n) => (now = n) };
}
test("local drawing owns its Goal and completion cannot finish or pause a replacement", () => {
  const { ctx, harness, store } = fixture();
  const token = ctx.beginInkGoal("在屏幕上写2027年新年快乐", {
    owner: true,
    scope: "desktop",
    revision: harness.revision(),
  });
  assert.equal(harness.goalCurrent().objective, "在屏幕上写2027年新年快乐");
  ctx.settleInkGoal("drawn", token);
  assert.equal(harness.goalCurrent().status, "completed");
  harness.replaceGoal("打开微信");
  ctx.settleInkGoal("drawn", token);
  ctx.settleInkGoal("failed", token);
  assert.equal(harness.goalCurrent().status, "active");
  assert.throws(() => ctx.beginInkGoal("draw", { owner: false }), /superseded/);
  store.clear();
});
test("real completion receipt enters shared memory after fade and never steals a concurrent dialogue turn", () => {
  const { ctx, harness, store, time } = fixture();
  const token = ctx.captureInkMemory({ owner: true, scope: "desktop" });
  const active = store.start();
  ctx.rememberInkResult("drawing", token);
  assert.equal(store.turns.length, 0, "ready ACK is not completion");
  time(4000);
  ctx.rememberInkResult("drawn", token, {
    pieces: [{ kind: "letters", text: "2027年新年快乐" }],
  });
  assert.equal(store.active, active);
  assert.equal(store.turns.length, 1);
  ctx.rememberInkResult("drawn", token, { pieces: [{ text: "duplicate" }] });
  assert.equal(store.turns.length, 1);
  store.finish(active, "谁在滑雪", "新闻答复", "answered", {
    speakerIdentity: owner,
    goal: harness.goalToken(),
  });
  time(151000); // Same gap as the real case: more than the transient 120s ink reference.
  const context = store.context("你还记得你在屏幕上写了什么字么", null, {
    scope: "desktop",
    speaker: owner,
  });
  assert(
    context.previousTurns.some((row) => row.answer.includes("2027年新年快乐")),
  );
  assert.equal(
    store.context("", null, { scope: "call", speaker: owner }),
    undefined,
  );
  assert.equal(
    store.context("", null, {
      scope: "desktop",
      speaker: { id: "guest1", role: "guest" },
    }),
    undefined,
  );
  store.clear();
});
test("failure, cleared memory and delayed renderer receipts cannot fabricate or revive history", () => {
  const { ctx, harness, store } = fixture();
  const token = ctx.captureInkMemory({ owner: true, scope: "desktop" });
  ctx.rememberInkResult("failed", token);
  ctx.rememberInkResult("drawn", token, {
    pieces: [{ text: "never completed" }],
  });
  assert.equal(store.turns.length, 0);
  const old = ctx.captureInkMemory({ owner: true, scope: "desktop" });
  store.clear();
  ctx.rememberInkResult("drawn", old, { pieces: [{ text: "old" }] });
  assert.equal(store.turns.length, 0);
  const current = ctx.captureInkMemory({ owner: true, scope: "desktop" });
  ctx.rememberInkResult("drawn", current, {
    pieces: [{ kind: "letters", text: "ABC" }],
  });
  ctx.rememberInkResult(
    "cleared",
    ctx.captureInkMemory({ owner: true, scope: "desktop" }),
  );
  assert.equal(
    store.turns.length,
    2,
    "clearing the overlay does not erase the prior operation",
  );
  store.clear();
});
