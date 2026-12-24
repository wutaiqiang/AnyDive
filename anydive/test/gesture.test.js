const test = require("node:test");
const assert = require("node:assert/strict");
const {
  GestureTracker,
  bestHand,
  mapGestureToAnswer,
  normalizeGesture,
} = require("../app/gesture");

test("gesture names normalize and the strongest hand wins", () => {
  assert.equal(normalizeGesture("thumb_up"), "thumbUp");
  assert.equal(normalizeGesture("point-left"), "pointLeft");
  assert.equal(normalizeGesture("none"), "none");
  assert.equal(
    bestHand({
      hands: [
        { gesture: "one", confidence: 0.42 },
        { gesture: "two", confidence: 0.91 },
      ],
    }).gesture,
    "two",
  );
});

test("gesture stability requires consecutive matching frames", () => {
  const tracker = new GestureTracker({ frames: 2, maxGapMs: 1000 });
  const frame = { hands: [{ gesture: "two", confidence: 0.9 }] };
  assert.equal(tracker.push(frame, 1000).stable, false);
  assert.equal(tracker.push(frame, 1300).stable, true);
  assert.equal(
    tracker.push({ hands: [{ gesture: "one", confidence: 0.9 }] }, 1500).stable,
    false,
  );
  assert.equal(tracker.push({ hands: [] }, 1600).gesture, "none");
  assert.equal(tracker.push(frame, 1800).stable, false);
});

test("number and confirmation gestures map to pending choices", () => {
  assert.equal(mapGestureToAnswer("one", ["A", "B"], "en"), "A");
  assert.equal(mapGestureToAnswer("two", ["A", "B", "C"], "zh-Hans"), "B");
  assert.equal(mapGestureToAnswer("three", ["A", "B"], "en"), null);
  assert.equal(mapGestureToAnswer("ok", ["继续", "取消"], "zh-Hans"), "继续");
  assert.equal(
    mapGestureToAnswer("thumbDown", ["继续", "取消"], "zh-Hans"),
    "取消",
  );
  assert.equal(mapGestureToAnswer("pointLeft", ["A", "B"], "en"), "A");
  assert.equal(mapGestureToAnswer("pointRight", ["A", "B"], "en"), "B");
  assert.equal(mapGestureToAnswer("fist", ["A", "B"], "en"), null);
});

test("yes/no gestures answer open questions and respect the speaker language", () => {
  assert.equal(mapGestureToAnswer("thumbUp", [], "zh-Hans"), "是");
  assert.equal(mapGestureToAnswer("thumbDown", [], "zh-Hans"), "不是");
  assert.equal(mapGestureToAnswer("ok", [], "en"), "yes");
  assert.equal(mapGestureToAnswer("thumbDown", [], "en"), "no");
  assert.equal(mapGestureToAnswer("one", [], "en"), null);
});
