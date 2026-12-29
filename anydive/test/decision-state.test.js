const test = require("node:test");
const assert = require("node:assert/strict");
const { decisionState } = require("../app/pilot/decision-state");

function fixture() {
  const goal = {
    id: 4,
    scope: "desktop",
    revision: 3,
    taskContract: {
      scope: "desktop",
      goalId: 4,
      revision: 3,
      version: 2,
      progressVersion: 7,
      outputVersion: 1,
      assessment: {
        version: 2,
        progressVersion: 7,
        outputVersion: 1,
        frame: 20,
        remaining: ["Collect the remaining two items"],
        nextStep: {
          obligationId: "collect",
          purpose: "Open the next uncollected article",
          target: "news category",
          expectedResult: "The category list is visible",
        },
      },
    },
  };
  const cycle = {
    steps: [
      { id: 1, revision: 2, status: "verified", evidence: "First item sent" },
      {
        id: 2,
        revision: 3,
        status: "pending",
        expectation: "Category visible",
      },
    ],
  };
  return { goal, cycle };
}

test("fast brain receives scoped verified progress and current advisory next step, never commands", () => {
  const { goal, cycle } = fixture();
  const value = decisionState(goal, cycle);
  assert.equal(value.backgroundPlan.state, "current");
  assert.equal(value.lastStep.status, "pending");
  assert.equal(value.verifiedProgress.length, 1);
  assert.equal(value.verifiedProgress[0].evidence, "First item sent");
  assert.equal(value.backgroundPlan.nextStep.target, "news category");
  goal.taskContract.assessment.nextStep.target = "unrelated control";
  cycle.steps[0].evidence = "changed later";
  assert.equal(value.backgroundPlan.nextStep.target, "news category");
  assert.equal(value.verifiedProgress[0].evidence, "First item sent");
  assert.match(value.policy, /without waiting for background planning/);
});

test("late slow recommendations never become the current next step after progress or steer", () => {
  for (const key of ["version", "progressVersion", "outputVersion"]) {
    const { goal, cycle } = fixture();
    goal.taskContract[key]++;
    const state = decisionState(goal, cycle);
    assert.equal(state.backgroundPlan.state, "historical");
    assert.equal(state.backgroundPlan.nextStep, undefined);
    assert.equal(state.backgroundPlan.remaining, undefined);
    assert.equal(state.verifiedProgress[0].evidence, "First item sent");
  }
  const { goal, cycle } = fixture();
  goal.revision++;
  assert.equal(decisionState(goal, cycle), undefined);
  goal.taskContract.revision = goal.revision;
  delete goal.taskContract.assessment;
  assert.equal(decisionState(goal, cycle).backgroundPlan.state, "not-ready");
});
