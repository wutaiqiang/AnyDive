const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, planBatch } = require("../app/pilot/dsl");
const { compile } = require("../app/pilot/desktop-actions");
const { repairCoordinate } = require("../app/pilot/coordinate-repair");
const { feedback } = require("../app/pilot/protocol-feedback");
const { ExecutionRecovery } = require("../app/pilot/response-loops");

const getError = (run) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  assert.fail("Expected rejection");
};
const command = (point) =>
  `expect "Requested result"\ntarget "Confirmed chat Send button"\nclick ${point}\ninspect`;

for (const point of [
  "1245,912",
  "-1,912",
  "0.5,912",
  "500,1001",
  "999999999999999999,912",
])
  test(`coordinate error is semantic and strict: ${point}`, () => {
    const error = getError(() => parse(command(point)));
    assert.equal(error.code, "coordinate-range");
    assert.equal(error.action, "click");
    assert.equal(error.line, 3);
    assert.equal(error.command, `click ${point}`);
    assert.match(
      feedback(error, "legacy"),
      /FULL selected display.*not screenshot pixels/,
    );
    assert.match(feedback(error, "legacy"), /Do not clamp/);
    assert.doesNotMatch(feedback(error, "legacy"), /Quote every text argument/);
    assert(
      !feedback(error, "legacy").includes(`click ${point}`),
      "do not repeat the rejected executable-looking coordinate pair in repair history",
    );
  });

test("typed coordinates preserve the same actionable error without allowing a valid prefix", () => {
  const error = getError(() =>
    compile({
      actions: [
        { action: "type", text: "must not execute" },
        { action: "click", x: 1245, y: 912 },
      ],
    }),
  );
  assert.equal(error.code, "coordinate-range");
  assert.equal(error.coordinate.field, "x");
  assert.equal(error.coordinate.value, "1245");
  assert.match(feedback(error, "typed"), /actions array/);
});

for (const point of ["1245,912", "1242,888", "-2,50", "0.1,33"])
  test(`fresh independent localization repairs ${point}, never converts or clamps it`, async () => {
    const input = command(point);
    let called = 0;
    const result = await repairCoordinate({
      input,
      error: getError(() => planBatch(input)),
      claim: () => true,
      ground: async (text) => {
        called++;
        assert.equal(text, input, "placeholder never reaches grounding");
        return {
          x: 864,
          y: 970,
          source: "consensus",
          votes: 2,
          targetVotes: 2,
        };
      },
    });
    assert.equal(called, 1);
    assert.deepEqual(result.plan.steps[0], { action: "click", x: 864, y: 970 });
    assert.equal(result.plan.steps.target, "Confirmed chat Send button");
    assert.match(result.commands, /click 864,970/);
    assert.equal(result.grounding.repair, "coordinate-range");
  });

for (const input of [
  "click 1245,912\ninspect",
  'target "button"\nclick 1245,912\ntype bare',
  'target "button"\nclick 1245,912\nclick 500,500',
  'target "button"\nclick 1245,912\npaste "unverified input"',
  'target "button"\ndelete "file"\nclick 1245,912',
  'target "button"\npress enter\nclick 1245,912',
])
  test(
    "unclear target or malformed/dependent batch is never silently repaired: " +
      input.split("\n").at(-1),
    async () => {
      const result = await repairCoordinate({
        input,
        error: getError(() => planBatch(input)),
        claim: () =>
          assert.fail("must validate whole batch before consuming allowance"),
        ground: () => assert.fail("no localization on invalid batch"),
      });
      assert.equal(result, null);
    },
  );

test("missing target evidence and cancellation never return executable repairs", async () => {
  const input = command("1245,912");
  const error = getError(() => planBatch(input));
  for (const result of [
    null,
    { x: 864, y: 970, source: "planner" },
    { x: 1245, y: 912, source: "consensus" },
  ])
    assert.equal(
      await repairCoordinate({
        input,
        error,
        claim: () => true,
        ground: async () => result,
      }),
      null,
    );
  const controller = new AbortController();
  await assert.rejects(
    repairCoordinate({
      input,
      error,
      claim: () => true,
      signal: controller.signal,
      ground: async () => {
        controller.abort();
        return { x: 864, y: 970, source: "consensus" };
      },
    }),
    { name: "AbortError" },
  );
});

const token = { scope: "desktop", goalId: 1, revision: 1 };
const contract = { ...token, version: 1 };
const advice = {
  version: 1,
  frame: 3,
  outcome: "continue",
  remaining: ["Send existing draft"],
  nextStep: {
    purpose: "Send existing draft",
    target: "Confirmed composer",
    strategy: "keyboard-navigation",
    expectedResult: "One sent message",
    obligationId: "send",
  },
};

test("invalid pointer cannot consume the untried keyboard route or reset failed methods", () => {
  const memory = {};
  let at = 100;
  const options = { clock: () => at, wallClock: () => 100000 + at };
  let loop = new ExecutionRecovery(memory, token, options);
  loop.enter("protocol-format", { frame: 1, evidence: "Invalid coordinates" });
  loop.reject([{ action: "click", x: 300, y: 400 }], { frame: 1 });
  loop.formatRetry(1);
  loop.consumeFormatRetry();
  assert(loop.plan());
  assert(loop.plan());
  assert(!loop.plan());
  assert(loop.advice(advice, contract));
  assert(loop.plan());
  const error = getError(() => parse(command("1245,912")));
  at = 300;
  assert(loop.rejectedProposal(error, 4));
  assert(
    loop.consumeFormatRetry(),
    "one immediate correction, no extra slow-model wait",
  );
  const snapshot = loop.context();
  assert.equal(snapshot.rejectedProposal.at, 300);
  assert.equal(snapshot.rejectedProposal.wallTime, 100300);
  assert.equal(snapshot.rejectedProposal.completed, 0);
  assert.equal(snapshot.activeAdvice.state, "admitted");
  assert.equal(snapshot.attemptedAdvice.length, 0);
  assert.equal(loop.canCorrectFormat(1), false);
  loop = new ExecutionRecovery(memory, token, options);
  at = 500;
  assert.equal(
    loop.rejectedProposal(error, 5),
    false,
    "reconstruction cannot refill the route correction",
  );
  assert.equal(loop.context().rejectedProposal.elapsedMs, 200);
  assert.equal(loop.context().rejectedProposal.count, 2);
  assert(loop.excluded([{ action: "click", x: 300, y: 400 }]));
  assert.equal(
    loop.claimCoordinateRepair(5),
    false,
    "admitted keyboard route wins over pixel recovery",
  );
});

test("unknown effects do not receive a corrective input permit; localization allowance survives rebuild", () => {
  const memory = {};
  let loop = new ExecutionRecovery(memory, token);
  assert(loop.claimCoordinateRepair(1));
  loop = new ExecutionRecovery(memory, token);
  assert(!loop.claimCoordinateRepair(2));
  loop.enter("protocol-format", { frame: 1 });
  loop.plan();
  loop.plan();
  assert(loop.advice(advice, contract));
  loop.enter("pending-send", { frame: 3, pendingEffect: true });
  assert(
    !loop.rejectedProposal(
      getError(() => parse(command("1245,912"))),
      4,
    ),
  );
  assert(!loop.consumeFormatRetry());
});
