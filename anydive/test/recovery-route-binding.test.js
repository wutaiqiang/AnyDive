const test = require("node:test");
const assert = require("node:assert/strict");
const { ExecutionRecovery } = require("../app/pilot/response-loops");

const token = { scope: "desktop", goalId: 1, revision: 1 };
const contract = { ...token, version: 1 };
const excluded = [{ action: "click", x: 30, y: 40 }];

test("route target mismatch stays diagnosable without leaking destination text", () => {
  const { fields } = require("../app/diagnostics");
  const row = fields(
    {
      loopState: "route-target-mismatch",
      frame: 9,
      target: "PRIVATE APP",
      evidence: "PRIVATE CONTENT",
    },
    "task-feedback",
  );
  assert.equal(row.loopState, "route-target-mismatch");
  assert.equal(row.frame, 9);
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE/);
});

function fixture(strategy = "focus", target = "Editor") {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  const advice = {
    version: 1,
    frame: 2,
    outcome: "continue",
    remaining: ["Fill the document"],
    obligations: [{ id: "edit", state: "pending" }],
    nextStep: {
      obligationId: "edit",
      purpose: "Reach the remaining field",
      strategy,
      target,
      expectedResult: "Document field ready",
    },
  };
  loop.enter("target-unverified", { frame: 1 });
  loop.reject(excluded, { frame: 1 });
  assert(loop.plan());
  assert(loop.plan());
  assert.equal(loop.plan(), false);
  assert(loop.advice(advice, contract));
  assert(loop.plan());
  return { loop, memory, advice };
}
function dispatch(
  loop,
  steps,
  frame = 3,
  receipt = { completed: steps.length },
) {
  const key = loop.proposed(steps, frame);
  loop.dispatched(steps, receipt, frame, key);
  assert.equal(loop.plan(), false, "input dispatch is not progress");
}
function verify(loop, steps, dispatchedFrame = 3, frame = dispatchedFrame + 1) {
  return loop.progress(`step:${dispatchedFrame}:${frame}`, {
    steps,
    dispatchedFrame,
    frame,
    evidence:
      "Independent native receipt verifies the ACTUAL dispatched target",
  });
}

for (const strategy of ["focus", "structured-ui"])
  for (const action of ["focus", "open", "switch"])
    test(`${strategy}: a verified ${action} to another app preserves the fact, not route credit`, () => {
      let { loop, memory, advice } = fixture(strategy);
      const wrong = [{ action, text: "Other Editor" }];
      dispatch(loop, wrong);
      assert.equal(loop.context().attemptedAdvice.length, 0);
      assert.equal(
        loop.advice({ ...advice, frame: 4 }, contract),
        false,
        "a paraphrased suggestion cannot preempt the pending actual receipt",
      );
      assert(verify(loop, wrong));
      assert(
        loop.plan(),
        "verified actual preparation allows a fresh decision, not route success",
      );
      assert.equal(
        loop.context().activeAdvice.lastDispatch.verification,
        "verified",
      );
      assert.equal(
        loop.context().activeAdvice.lastDispatch.targetMatched,
        false,
      );
      assert.equal(loop.context().activeAdvice.verifiedStep, undefined);
      assert.equal(loop.context().activeAdvice.preparations?.length || 0, 0);
      loop = new ExecutionRecovery(memory, token);
      assert.equal(
        loop.plan(),
        false,
        "worker reconstruction cannot launder the wrong destination",
      );
      assert.equal(loop.advice({ ...advice, frame: 3 }, contract), false);
      assert(loop.advice({ ...advice, frame: 5 }, contract));
      assert(
        loop.plan(),
        "the intended route is still untried; one correction is allowed",
      );
      const correct = [{ action, text: "Editor" }];
      dispatch(loop, correct, 6);
      verify(loop, correct, 6);
      assert(loop.plan(), "a correctly verified route must continue");
      assert.equal(loop.context().admission.reason, "verified-preparation");
      verify(loop, correct, 6, 8);
      assert.equal(
        loop.plan(),
        false,
        "duplicate proof cannot refill the continuation",
      );
      assert(loop.excluded(excluded), "unrelated failed inputs stay excluded");
    });

for (const [target, actual] of [
  ["微信", "WeChat"],
  ["My Custom App", "my custom app.app"],
  ["Ｗｏｒｋ Editor", "work editor"],
])
  test(`positive app identity accepts normalization and aliases: ${target}`, () => {
    const { loop } = fixture("structured-ui", target);
    const steps = [{ action: "focus", text: actual }];
    dispatch(loop, steps);
    verify(loop, steps);
    assert(loop.plan());
    assert.equal(
      loop.context().attemptedAdvice.length,
      0,
      "focus preparation is not a structured-interface attempt",
    );
  });

test("unknown destination correspondence is not a match; clarification consumes the same route's correction", () => {
  const { loop, advice } = fixture("structured-ui", "Editor composer");
  const steps = [{ action: "focus", text: "Editor" }];
  dispatch(loop, steps);
  verify(loop, steps);
  assert(
    loop.plan(),
    "native preparation is known; free-form advice is not identity proof",
  );
  assert.equal(loop.context().activeAdvice.verifiedStep, undefined);
  assert(
    loop.advice(
      {
        ...advice,
        frame: 5,
        nextStep: { ...advice.nextStep, target: "Editor" },
      },
      contract,
    ),
  );
  assert(loop.plan());
  dispatch(loop, steps, 6);
  verify(loop, steps, 6);
  assert.equal(
    loop.plan(),
    false,
    "repeated preparation does not buy another decision",
  );
  assert.equal(loop.state.adviceRoutes.length, 1);
  assert(loop.excluded(excluded));
});

test("verified task content advances independently of advice without clearing unrelated failed methods", () => {
  const { loop } = fixture();
  assert(loop.formatRetry());
  loop.consumeFormatRetry();
  const steps = [
    { action: "focus", text: "Other Editor" },
    { action: "type", text: "Draft" },
  ];
  dispatch(loop, steps);
  assert(verify(loop, steps));
  assert.equal(loop.state.mode, "working");
  assert(loop.plan());
  assert.equal(loop.canCorrectFormat(), true);
  assert(loop.excluded(excluded));
});

test("a zero-dispatch wrong-target proposal cannot obtain another decision from paraphrased advice alone", () => {
  const { loop, advice } = fixture();
  const steps = [{ action: "focus", text: "Other Editor" }];
  dispatch(loop, steps, 3, { completed: 0, interrupted: true });
  for (let frame = 4; frame < 10; frame++) {
    assert.equal(loop.advice({ ...advice, frame }, contract), false);
    assert.equal(loop.plan(), false);
  }
  assert.equal(loop.context().attemptedAdvice.length, 0);
});

test("fresh supervision can clarify an ambiguous unsent app target once, without claiming the app was opened", () => {
  const { loop, advice } = fixture("structured-ui", "Editor composer");
  const steps = [{ action: "focus", text: "Editor" }];
  dispatch(loop, steps, 3, { completed: 0 });
  const clarified = {
    ...advice,
    frame: 4,
    nextStep: { ...advice.nextStep, target: "Editor" },
  };
  assert(loop.advice(clarified, contract));
  assert(loop.plan());
  assert.equal(loop.context().activeAdvice.verifiedStep, undefined);
  assert.equal(loop.advice({ ...clarified, frame: 5 }, contract), false);
  dispatch(loop, steps, 6);
  verify(loop, steps, 6);
  assert(loop.plan());
  assert(loop.excluded(excluded));
});

test("wrong-target evidence cannot become a supervised protocol-repair permit", () => {
  let { loop, memory, advice } = fixture();
  const wrong = [{ action: "focus", text: "Other Editor" }];
  dispatch(loop, wrong);
  verify(loop, wrong);
  assert(loop.advice({ ...advice, frame: 5 }, contract));
  assert(loop.plan());
  dispatch(loop, wrong, 6);
  verify(loop, wrong, 6);
  loop.handoffFormat(8, "Malformed continuation; zero input");
  loop = new ExecutionRecovery(memory, token);
  assert.equal(loop.advice({ ...advice, frame: 9 }, contract), false);
  assert.equal(loop.plan(), false);
  assert.equal(loop.protocol.reviewedCorrection, undefined);
});

test("stale or interrupted receipts do not verify a route through the protocol repair side door", () => {
  for (const invalid of ["stale", "interrupted", "wrong-frame"]) {
    const { loop, advice } = fixture();
    const steps = [{ action: "focus", text: "Editor" }];
    dispatch(loop, steps, 3, {
      completed: 1,
      interrupted: invalid === "interrupted",
    });
    verify(
      loop,
      steps,
      invalid === "wrong-frame" ? 2 : 3,
      invalid === "stale" ? 3 : 4,
    );
    assert.equal(loop.plan(), false);
    loop.handoffFormat(5, "Malformed continuation; zero input");
    assert.equal(loop.advice({ ...advice, frame: 6 }, contract), false);
    assert.equal(loop.plan(), false);
  }
});

test("a verified preparation of a structured route can repair one malformed dependent batch without repeating focus", () => {
  const { loop, advice } = fixture("structured-ui");
  const steps = [{ action: "focus", text: "Editor" }];
  dispatch(loop, steps);
  verify(loop, steps);
  assert(loop.plan());
  loop.handoffFormat(5, "Malformed continuation; zero input");
  assert(loop.advice({ ...advice, frame: 6 }, contract));
  assert(loop.plan());
  assert.equal(loop.context().admission.reason, "supervised-protocol-repair");
  assert.equal(loop.context().attemptedAdvice.length, 0);
  loop.handoffFormat(7, "Malformed again");
  assert.equal(loop.advice({ ...advice, frame: 8 }, contract), false);
});

test("supervision changing the destination cannot reuse a different target's verified protocol credit", () => {
  const { loop, advice } = fixture();
  const steps = [{ action: "focus", text: "Editor" }];
  dispatch(loop, steps);
  verify(loop, steps);
  assert(loop.plan());
  loop.handoffFormat(5, "Malformed continuation; zero input");
  assert.equal(
    loop.advice(
      {
        ...advice,
        frame: 6,
        nextStep: { ...advice.nextStep, target: "Other Editor" },
      },
      contract,
    ),
    false,
  );
  assert.equal(loop.plan(), false);
});

test("a delayed correct-app receipt cannot give credit after a newer off-route dispatch, including reconstruction", () => {
  let { loop, memory, advice } = fixture();
  const correct = [{ action: "focus", text: "Editor" }];
  const wrong = [{ action: "focus", text: "Other Editor" }];
  dispatch(loop, correct);
  dispatch(loop, wrong, 5);
  loop = new ExecutionRecovery(memory, token);
  verify(loop, correct, 3, 6);
  assert.equal(loop.plan(), false);
  assert.equal(loop.context().activeAdvice.verifiedStep, undefined);
  verify(loop, wrong, 5, 7);
  assert(
    loop.plan(),
    "current verified preparation advances without verifying the wrong advice",
  );
  loop.handoffFormat(8, "Malformed continuation");
  assert.equal(loop.advice({ ...advice, frame: 9 }, contract), false);
});

test("a delayed wrong-app receipt cannot override a newer correctly verified route", () => {
  const { loop } = fixture();
  const correct = [{ action: "focus", text: "Editor" }];
  const wrong = [{ action: "focus", text: "Other Editor" }];
  dispatch(loop, wrong);
  dispatch(loop, correct, 5);
  verify(loop, correct, 5, 6);
  assert(loop.plan());
  verify(loop, wrong, 3, 7);
  assert.equal(loop.plan(), false);
  assert.equal(loop.context().activeAdvice.verifiedStep.dispatchedFrame, 5);
  assert.equal(loop.context().activeAdvice.lastDispatch.targetMatched, true);
});
