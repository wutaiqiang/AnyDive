const { test } = require("node:test");
const assert = require("node:assert/strict");
const { BUDGETS, withBudget } = require("../app/harness/budget");

test("withBudget resolves the fallback once the ceiling is reached", async () => {
  let timer;
  const wait = new Promise((resolve) => {
    timer = setTimeout(resolve, 1000);
  });
  const started = performance.now();
  const value = await withBudget(wait, 20, { known: false, owner: true });
  clearTimeout(timer);
  assert.deepEqual(value, { known: false, owner: true });
  assert.ok(performance.now() - started < 1000);
});

test("withBudget keeps a result that arrives inside the budget", async () => {
  const value = await withBudget(Promise.resolve("ok"), 500, "late");
  assert.equal(value, "ok");
});

test("200 ms target is not claimed achieved by changing endpointing or soft budgets", () => {
  // One VAD frame is 32 ms. Endpoint silence plus the merge window is the
  // floor before a model result can be committed.
  const floor = BUDGETS.endpointFrames * 32 + BUDGETS.mergeMs;
  assert.equal(BUDGETS.responseTargetMs, 200);
  assert.ok(floor > BUDGETS.responseTargetMs, `floor ${floor} ms`);
  assert.ok(floor <= 400);
  // Grounding plus the voiceprint budget must still fit the 1 s ceiling.
  assert.ok(BUDGETS.groundMs + BUDGETS.voiceprintMs <= BUDGETS.responseLimitMs);
  assert.ok(BUDGETS.bargeInMs <= 150);
  assert.ok(BUDGETS.preselectMs <= 500);
});
