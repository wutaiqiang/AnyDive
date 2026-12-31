const test = require("node:test");
const assert = require("node:assert/strict");
const { groundingFeedback } = require("../app/pilot/grounding-feedback");
const { parse, planBatch } = require("../app/pilot/dsl");

test("disputed keyboard focus returns the missing immediate target, not just another coordinate retry", () => {
  const feedback = groundingFeedback(
    { rejection: "conflicting-lanes" },
    "click 968,414\npress pagedown",
    33,
  );
  assert.equal(feedback.reason, "conflicting-lanes");
  assert.equal(feedback.clickPurpose, "keyboard-navigation");
  assert.equal(feedback.missingStepTarget, true);
  assert.match(feedback.policy, /Supply target and expect metadata/);
  assert.match(feedback.policy, /omit the preparatory click/);
  assert.doesNotMatch(JSON.stringify(feedback), /968|414/);
  const explicit = groundingFeedback(
    {},
    'target "Chat history pane"\nclick 968,414\npress pagedown',
    34,
  );
  assert.equal(explicit.missingStepTarget, undefined);
  assert.equal(explicit.target, "Chat history pane");
});

test("grounding disagreement returns semantic evidence to the brain, not rejected coordinates", () => {
  const feedback = groundingFeedback(
    {
      rejection: "ambiguous-votes",
      crops: [
        { state: "point", label: "搜索", x: 320, y: 232, output: "PRIVATE" },
        { state: "point", label: "请输入消息", x: 473, y: 740 },
        { state: "none", label: "not evidence" },
      ],
    },
    'expect "Search results appear"\ntarget "Global search field"\nclick 320,232\ntype "PRIVATE"',
    20,
  );
  assert.equal(feedback.reason, "ambiguous-votes");
  assert.deepEqual(feedback.candidateLabels, ["搜索", "请输入消息"]);
  assert.equal(feedback.target, "Global search field");
  assert.doesNotMatch(JSON.stringify(feedback), /PRIVATE|320|232|473|740/);
  assert.match(feedback.policy, /Preserve verified task progress/);
});

test("semantic target is bounded metadata across parsing, barriers and streaming prefixes", () => {
  const commands =
    'expect "The contact results are visible"\ntarget "Global search field"\nclick 320,232\ntype "name"\ninspect';
  const steps = parse(commands);
  assert.equal(steps.target, "Global search field");
  assert.equal(steps.expectation, "The contact results are visible");
  assert.deepEqual(
    steps.map((s) => s.action),
    ["click", "type", "inspect"],
  );
  const split = planBatch(commands, "win32", true);
  assert.equal(split.steps.target, "Global search field");
  assert.equal(split.steps.length, 1);
  assert.match(split.discarded, /type/);
  assert.equal(parse('expect "result"\ntarget "field"').length, 0);
  for (const bad of [
    'click 320,232\ntarget "field"',
    'target "field"\ntarget "other"\nclick 320,232',
    'target "field"\ndone "ok"',
    `target ${JSON.stringify("a".repeat(241))}\nclick 1,2`,
    'delete "item"\ntarget "field"\nclick 1,2',
  ])
    assert.throws(() => parse(bad), bad);
});

test("observer outages are missing evidence, not target absence or raw provider instructions", () => {
  for (const result of [
    { unavailable: true, detail: "PRIVATE provider body" },
    { failed: 2, found: 0 },
    { budgetReason: "deadline", rejection: "no-target" },
    { crops: [{ state: "cancelled" }, { state: "error" }] },
  ]) {
    const feedback = groundingFeedback(
      result,
      'target "Save"\nclick 200,300',
      3,
      2,
    );
    assert.equal(feedback.reason, "observer-unavailable");
    assert.equal(feedback.recovery, "clarify-or-alternative");
    assert.match(feedback.policy, /NOT evidence that the target is absent/);
    assert.doesNotMatch(JSON.stringify(feedback), /PRIVATE|200|300/);
  }
  assert.equal(
    groundingFeedback({ crops: [{ state: "none" }] }, "click 1,2", 1).reason,
    "target-not-established",
  );
  assert.equal(
    groundingFeedback(
      {
        failed: 1,
        found: 2,
        budgetReason: "deadline",
        rejection: "ambiguous-votes",
      },
      "click 1,2",
      1,
    ).reason,
    "ambiguous-votes",
    "a partially failed fan-out still has meaningful disagreement",
  );
});

test("mere movement, focus and copy do not resolve a rejected target", () => {
  const { groundingReplacement } = require("../app/pilot/grounding-feedback");
  for (const commands of [
    "scroll 300",
    "move 100,200",
    "press tab",
    "press shift+tab",
    "press down",
    "press cmd+c",
    "inspect",
  ])
    assert.equal(groundingReplacement(parse(commands), false), false, commands);
  assert.equal(groundingReplacement(parse("click 100,200"), false), false);
  assert.equal(groundingReplacement(parse("click 100,200"), true), true);
  assert.equal(groundingReplacement(parse("press cmd+s"), false), true);
});

test("bound textfield focus is only a candidate replacement with independent review and its matching native receipt", () => {
  const { groundingReplacement } = require("../app/pilot/grounding-feedback");
  const steps = parse('focus_next "textfield:Message"');
  const receipt = {
    action: "focus_next",
    target: "textfield:Message",
    stepIndex: 0,
    status: "verified",
  };
  assert.equal(groundingReplacement(steps, false), false);
  assert.equal(
    groundingReplacement(steps, false, { interfaces: [receipt] }),
    false,
  );
  assert.equal(
    groundingReplacement(steps, false, { independentReview: true }),
    false,
  );
  for (const patch of [
    { status: "unknown" },
    { target: "textfield:Other" },
    { stepIndex: 1 },
    { action: "focus_previous" },
  ])
    assert.equal(
      groundingReplacement(steps, false, {
        independentReview: true,
        interfaces: [{ ...receipt, ...patch }],
      }),
      false,
    );
  assert.equal(
    groundingReplacement(steps, false, {
      independentReview: true,
      interfaces: [receipt],
    }),
    true,
  );
  assert.equal(
    groundingReplacement(parse('focus_next "button:Send"'), false, {
      independentReview: true,
      interfaces: [{ ...receipt, target: "button:Send" }],
    }),
    false,
  );
});
