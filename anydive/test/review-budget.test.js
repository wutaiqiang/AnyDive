const test = require("node:test");
const assert = require("node:assert/strict");
const {
  reviewBudget,
  boundedReviewBudget,
  stepReviewBudget,
  boundedStepReviewBudget,
} = require("../app/pilot/review-budget");

test("review budget grows only for recovery and stays bounded", () => {
  assert.equal(reviewBudget(), 2500);
  assert.equal(reviewBudget(1), 5000);
  assert.equal(reviewBudget(99), 5000);
  assert.equal(boundedReviewBudget(1), 2500);
  assert.equal(boundedReviewBudget(99999), 5000);
  assert.equal(boundedReviewBudget(Infinity), 2500);
});

test("step eyes keep one request beyond the fast target but all recaptures share a deadline", () => {
  const pending = {};
  assert.equal(stepReviewBudget(pending, 100), 8000);
  assert.equal(stepReviewBudget(pending, 4300), 7800);
  assert.equal(stepReviewBudget(pending, 10100), 2000);
  assert.equal(stepReviewBudget(pending, 12100), 0);
  assert.equal(stepReviewBudget(pending, 13100), 0);
  assert.equal(boundedStepReviewBudget(1500), 1500);
  assert.equal(boundedStepReviewBudget(999999), 8000);
});

test("actual viewport and step HTTP requests receive the recovery ceiling, not the retired 1500 ms timeout", async (t) => {
  const budgets = [];
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms) => {
    budgets.push(ms);
    return timeout(ms);
  });
  const route = {
    host: "ollama",
    base: "http://localhost:11434/v1",
    model: "fixture",
  };
  const invoke = async (module, extra, result) =>
    module.review(route, {
      ...extra,
      timeoutMs: 5000,
      transport: async () =>
        Response.json({
          choices: [{ message: { content: JSON.stringify(result) } }],
        }),
    });
  await invoke(
    require("../app/pilot/viewport-review"),
    { image: "fresh-frame", request: "Find section" },
    {
      kind: "seek",
      outcome: "reached",
      evidence: "The section heading is visible",
    },
  );
  await invoke(
    require("../app/pilot/step-review"),
    { before: "before", after: "after", request: "Open chat" },
    { outcome: "verified", evidence: "The intended chat is open" },
  );
  assert(budgets.filter((ms) => ms === 5000).length >= 2);
  assert(!budgets.includes(1500));
});
