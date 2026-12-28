const test = require("node:test");
const assert = require("node:assert/strict");
const { groundingFeedback } = require("../app/pilot/grounding-feedback");
const { parse, planBatch } = require("../app/pilot/dsl");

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
