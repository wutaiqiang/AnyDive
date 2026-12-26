const test = require("node:test"),
  assert = require("node:assert/strict");
const { navigationCorrection } = require("../app/pilot/navigation-correction");
const { batchGuard } = require("../app/pilot/loop-guard");
const effect = {
  label: "新闻详情",
  dispatchedFrame: 21,
  observedFrame: 22,
  outcome: "still-list",
};
const step = { action: "click", x: 806, y: 576 };
const target = {
  label: effect.label,
  role: "navigation",
  votes: 2,
  targetVotes: 2,
  confidence: 0.96,
  box: [728, 550, 883, 602],
};
test("correction authority is frame/receipt/target-bound, never stale, unsafe or a second replay", () => {
  assert(navigationCorrection(effect, 1, 22, [step], target));
  for (const [state, attempts, frame, steps, grounding] of [
    [{ ...effect, outcome: "uncertain" }, 1, 22, [step], target],
    [{ ...effect, outcome: "opened" }, 1, 22, [step], target],
    [{ ...effect, dispatchedFrame: 22 }, 1, 22, [step], target],
    [effect, 1, 23, [step], target],
    [effect, 2, 22, [step], target],
    [effect, 1, 22, [step, { action: "press", text: "enter" }], target],
    [effect, 1, 22, [{ ...step, deletion: true }], target],
    [effect, 1, 22, [{ ...step, x: 728 }], target],
    [effect, 1, 22, [step], { ...target, role: "action" }],
    [effect, 1, 22, [step], { ...target, label: "另一个新闻" }],
    [effect, 1, 22, [step], { ...target, votes: undefined }],
    [effect, 1, 22, [step], { ...target, targetVotes: 1 }],
    [effect, 1, 22, [step], { ...target, confidence: 0.7 }],
    [
      { ...effect, label: "确认支付" },
      1,
      22,
      [step],
      { ...target, label: "确认支付" },
    ],
  ])
    assert.equal(
      navigationCorrection(state, attempts, frame, steps, grounding),
      null,
    );
});
test("generic loop guard consumes each independent correction at most once", () => {
  const guard = batchGuard();
  const view = Uint8Array.from({ length: 5760 }, () => 20);
  assert.equal(guard([step], "same", view, target), null);
  const correction = navigationCorrection(effect, 1, 22, [step], target);
  assert.equal(guard([step], "same", view, target, correction), null);
  assert(guard([step], "same", view, target, correction));
});
