const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, planBatch } = require("../app/pilot/dsl");
const { ExecutionRecovery } = require("../app/pilot/response-loops");
const history = require("../scripts/fixtures/recovery-noise-history.json");
const {
  combinations,
  runCombination,
} = require("../scripts/eval-recovery-matrix");

for (const row of history.commands)
  test("historical public command: " + row.command, () => {
    if (row.expected === "reject") assert.throws(() => planBatch(row.command));
    else assert.doesNotThrow(() => planBatch(row.command));
    if (row.expected === "accept-horizontal")
      assert.deepEqual(parse(row.command), [
        { action: "scroll", dy: 0, dx: 400 },
      ]);
  });

test("authentication/payment/provider rejections are not transient recovery retries", () => {
  const loop = new ExecutionRecovery(
    {},
    { scope: "desktop", goalId: 1, revision: 1 },
  );
  loop.enter("input-method", { frame: 1 });
  for (const status of [400, 401, 402, 403])
    assert.equal(loop.retryReview({ status }), false);
  assert(loop.retryReview({ status: 503 }));
  assert.equal(loop.retryReview({ status: 503 }), false);
});

test(
  "all 13824 bounded noise combinations satisfy continuation and withholding contracts",
  { timeout: 60000 },
  async () => {
    let count = 0,
      continued = 0,
      withheld = 0;
    for (const options of combinations()) {
      const result = await runCombination(options, ++count);
      assert.equal(
        result.status,
        "passed",
        JSON.stringify({ case: count, ...result }),
      );
      if (result.outcome === "continued-once") continued++;
      else withheld++;
    }
    assert.equal(count, 13824);
    assert.equal(continued, 3456);
    assert.equal(withheld, 10368);
  },
);
