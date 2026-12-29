const test = require("node:test");
const assert = require("node:assert/strict");
const { reconcileTurn, bindContract } = require("../app/pilot/task-contract");
const token = { scope: "desktop", goalId: 1, revision: 2 };
test("an output objective cannot accidentally resume an unrelated atomic goal", () => {
  const prior = {
    completion: { kind: "scroll", direction: "up", amount: "one" },
  };
  const result = reconcileTurn(
    {
      mode: "action",
      operation: "continue",
      replyMode: "read-aloud",
      completion: prior.completion,
    },
    prior,
  );
  assert.deepEqual(result, {
    mode: "action",
    operation: "new",
    replyMode: "read-aloud",
  });
  assert.equal(prior.completion.kind, "scroll");
});
test("resume preserves outstanding output even when the next router omits its field", () => {
  const memory = {};
  bindContract(memory, token, { replyMode: "read-aloud" }, "new");
  const reviewed = reconcileTurn(
    {
      mode: "action",
      operation: "continue",
      completion: { kind: "scroll", direction: "down", amount: "one" },
    },
    memory.taskContract,
  );
  assert.equal(reviewed.completion, undefined);
  assert.equal(reviewed.replyMode, "read-aloud");
  const next = bindContract(
    memory,
    { ...token, revision: 3 },
    reviewed,
    "continue",
  );
  assert.equal(next.replyMode, "read-aloud");
  const replacement = bindContract(memory, { ...token, goalId: 2 }, {}, "new");
  assert.equal(replacement.replyMode, undefined);
});
test("a different terminal expectation is new work, not revival of old player/scroll state", () => {
  for (const [prior, next] of [
    [
      { kind: "media", state: "paused" },
      { kind: "media", state: "playing" },
    ],
    [
      { kind: "scroll", direction: "up", amount: "one" },
      { kind: "scroll", direction: "down", amount: "one" },
    ],
  ]) {
    assert.equal(
      reconcileTurn(
        { mode: "action", operation: "continue", completion: next },
        { completion: prior },
      ).operation,
      "new",
    );
  }
});

test("steering preserves output but a replacement task may drop it without magic cancellation words", () => {
  const memory = {};
  bindContract(memory, token, { replyMode: "read-aloud" }, "new");
  const review = reconcileTurn(
    { mode: "action", operation: "modify" },
    memory.taskContract,
  );
  assert.equal(review.replyMode, "read-aloud");
  assert.equal(
    bindContract(memory, { ...token, revision: 3 }, {}, "modify").replyMode,
    "read-aloud",
  );
  const replacement = bindContract(memory, { ...token, goalId: 2 }, {}, "new");
  assert.equal(replacement.replyMode, undefined);
});
