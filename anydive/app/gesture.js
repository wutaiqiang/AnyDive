// Pure gesture state and answer mapping. The macOS Vision bridge returns a
// compact list of hands; this module confirms stability and maps gestures to
// pending question choices without sending camera frames to a remote model.
const numeric = {
  one: 0,
  two: 1,
  three: 2,
  four: 3,
};
const aliases = new Map([
  ["1", "one"],
  ["one", "one"],
  ["2", "two"],
  ["two", "two"],
  ["3", "three"],
  ["three", "three"],
  ["4", "four"],
  ["four", "four"],
  ["5", "five"],
  ["five", "five"],
  ["ok", "ok"],
  ["thumbup", "thumbUp"],
  ["thumbsup", "thumbUp"],
  ["thumb_up", "thumbUp"],
  ["thumbdown", "thumbDown"],
  ["thumbsdown", "thumbDown"],
  ["thumb_down", "thumbDown"],
  ["pointleft", "pointLeft"],
  ["point_left", "pointLeft"],
  ["pointright", "pointRight"],
  ["point_right", "pointRight"],
  ["fist", "fist"],
  ["none", "none"],
]);
const positive =
  /^(?:是|好的?|确认|确定|继续|可以|同意|对|yes|ok|okay|confirm|continue|approve|sure)$/iu;
const negative =
  /^(?:否|不|不是|取消|不要|停止|不用|no|nope|cancel|stop|decline)$/iu;

function normalizeGesture(value) {
  if (typeof value !== "string") return "none";
  return (
    aliases.get(
      value
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, ""),
    ) || "none"
  );
}

function bestHand(result) {
  const hands = Array.isArray(result?.hands) ? result.hands : [];
  if (!hands.length) return null;
  const usable = hands
    .map((hand) => ({
      ...hand,
      gesture: normalizeGesture(hand?.gesture),
      confidence: Number(hand?.confidence) || 0,
    }))
    .filter((hand) => hand.gesture !== "none");
  usable.sort((a, b) => b.confidence - a.confidence);
  return usable[0] || null;
}

class GestureTracker {
  constructor({ frames = 2, maxGapMs = 1600, minConfidence = 0.35 } = {}) {
    this.frames = frames;
    this.maxGapMs = maxGapMs;
    this.minConfidence = minConfidence;
    this.reset();
  }
  reset() {
    this.history = [];
    this.last = "none";
    this.lastAt = 0;
  }
  push(result, now = performance.now()) {
    const hand = bestHand(result);
    const gesture = hand?.gesture || "none";
    if (gesture === "none") {
      this.reset();
      return { stable: false, gesture, confidence: 0, hand: null, count: 0 };
    }
    if (
      gesture !== this.last ||
      now - this.lastAt > this.maxGapMs ||
      now < this.lastAt
    ) {
      this.history = [];
      this.last = gesture;
    }
    this.lastAt = now;
    if (hand.confidence >= this.minConfidence)
      this.history.push({
        gesture,
        confidence: hand.confidence,
        at: now,
        hand,
      });
    else this.history = [];
    const recent = this.history.slice(-this.frames);
    const stable =
      recent.length >= this.frames &&
      recent.every((row) => row.gesture === gesture);
    return {
      stable,
      gesture,
      confidence: hand.confidence,
      hand,
      count: recent.length,
    };
  }
}

function mapGestureToAnswer(gesture, options = [], language = "en") {
  const name = normalizeGesture(gesture);
  const choices = (Array.isArray(options) ? options : [])
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .filter(Boolean)
    .slice(0, 5);
  if (Object.hasOwn(numeric, name)) {
    const index = numeric[name];
    return choices[index] || null;
  }
  const zh = /^zh(?:[-_]|$)/iu.test(language || "");
  const ko = /^ko(?:[-_]|$)/iu.test(language || "");
  if (name === "thumbUp" || name === "ok") {
    const match = choices.find((value) => positive.test(value));
    if (match) return match;
    if (choices.length === 1) return choices[0];
    if (!choices.length) return zh ? "是" : ko ? "네" : "yes";
    return choices[0];
  }
  if (name === "thumbDown") {
    const match = choices.find((value) => negative.test(value));
    if (match) return match;
    if (choices.length === 2) return choices[1];
    if (!choices.length) return zh ? "不是" : ko ? "아니요" : "no";
    return null;
  }
  if (name === "pointLeft" && choices.length >= 2) return choices[0];
  if (name === "pointRight" && choices.length >= 2) return choices[1];
  return null;
}

module.exports = {
  GestureTracker,
  bestHand,
  mapGestureToAnswer,
  normalizeGesture,
};
