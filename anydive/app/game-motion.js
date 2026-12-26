// One confirmed mapping, one latest observation, one input owner. No model
// calls or queued paths: the user's hand is the controller, not an agent.
const MAX_AGE_MS = 180;
const keys = new Set([
  "space",
  "enter",
  "up",
  "down",
  "left",
  "right",
  "w",
  "a",
  "s",
  "d",
  "q",
  "e",
  "r",
  "f",
  "1",
  "2",
  "3",
  "4",
]);
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
function mapping(value, nested = false) {
  if (
    !value ||
    !["move", "drag", "click", "key", "hold"].includes(value.action) ||
    !["continuous", "fist", "ok", "one", "thumbUp"].includes(value.trigger) ||
    typeof value.mirror !== "boolean" ||
    (["click", "key", "hold"].includes(value.action) &&
      value.trigger === "continuous") ||
    (["key", "hold"].includes(value.action) && !keys.has(value.key)) ||
    (value.button != null && !["left", "right"].includes(value.button)) ||
    (value.action === "hold" &&
      (!Number.isInteger(value.durationMs) ||
        value.durationMs < 50 ||
        value.durationMs > 500)) ||
    (nested && value.extras != null)
  )
    throw Error("Choose a supported game mapping.");
  let extras;
  if (value.extras != null) {
    if (
      !Array.isArray(value.extras) ||
      value.extras.length > 4 ||
      (value.action === "drag" && value.trigger === "continuous")
    )
      throw Error("Choose non-conflicting game mappings.");
    extras = value.extras.map((v) =>
      mapping({ ...v, mirror: value.mirror }, true),
    );
    if (
      extras.some(
        (v) =>
          v.trigger === "continuous" ||
          !["click", "key", "hold"].includes(v.action),
      ) ||
      new Set([value.trigger, ...extras.map((v) => v.trigger)]).size !==
        extras.length + 1
    )
      throw Error("Choose distinct gestures for each mapping.");
  }
  return {
    action: value.action,
    trigger: value.trigger,
    mirror: value.mirror,
    key: ["key", "hold"].includes(value.action) ? value.key : "",
    ...(value.action === "click" && value.button === "right"
      ? { button: "right" }
      : {}),
    ...(value.action === "hold" ? { durationMs: value.durationMs } : {}),
    ...(extras?.length ? { extras } : {}),
  };
}
function rectangle(r) {
  return (
    !!r &&
    [r.x, r.y, r.width, r.height].every(Number.isFinite) &&
    r.width >= 40 &&
    r.height >= 40 &&
    r.width <= 16000 &&
    r.height <= 16000
  );
}
function sameTarget(a, b) {
  return (
    !!a &&
    !!b &&
    ["pid", "id", "stamp", "x", "y", "width", "height"].every(
      (k) => a[k] === b[k],
    )
  );
}
class MotionSession {
  constructor({ emit = () => {}, now = () => performance.now() } = {}) {
    this.emit = emit;
    this.now = now;
    this.phase = "off";
    this.revision = 0;
    this.held = false;
  }
  configure(value, region) {
    const rule = mapping(value);
    if (!rectangle(region)) throw Error("Select a valid game area.");
    this.pause("mapping-changed");
    this.rule = rule;
    this.region = { ...region };
    this.range = { x: 0.15, y: 0.15, width: 0.7, height: 0.7 };
    this.phase = "preview";
    this.reason = "";
    this.revision++;
    this.reset();
  }
  reset() {
    this.point = null;
    this.raw = null;
    this.lastAt = -Infinity;
    this.released = false;
    this.pressed = false;
    this.pressFrames = 0;
    this.goodFrames = 0;
    this.extraState = (this.rule?.extras || []).map(() => ({
      released: false,
      pressed: false,
      frames: 0,
    }));
  }
  calibrate() {
    if (!["preview", "paused"].includes(this.phase))
      throw Error("Return to preview before calibration.");
    this.phase = "calibrating";
    this.reason = "";
    this.reset();
    this.calibration = { until: this.now() + 2500, points: [] };
  }
  finishCalibration() {
    const points = this.calibration?.points || [];
    this.calibration = null;
    this.phase = "preview";
    this.reset();
    if (points.length < 12) return (this.reason = "calibration-small");
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    const x = clamp(Math.min(...xs) - 0.025, 0, 0.8);
    const y = clamp(Math.min(...ys) - 0.025, 0, 0.8);
    const width = clamp(Math.max(...xs) + 0.025, 0.2, 1) - x;
    const height = clamp(Math.max(...ys) + 0.025, 0.2, 1) - y;
    if (width < 0.2 || height < 0.2) return (this.reason = "calibration-small");
    this.range = { x, y, width, height };
    this.reason = "calibrated";
    this.revision++;
  }
  preview() {
    if (!this.rule) throw Error("Choose a mapping first.");
    this.pause("preview");
    this.phase = "preview";
    this.reset();
  }
  activate() {
    if (
      this.phase !== "preview" ||
      this.goodFrames < 3 ||
      !this.released ||
      this.pressed ||
      this.now() - this.lastAt > MAX_AGE_MS
    )
      throw Error("Preview one open hand before enabling game input.");
    this.phase = "active";
    this.reason = "";
  }
  release() {
    let failure;
    if (this.held) {
      try {
        this.emit({ type: "up", point: this.point });
        this.held = false;
      } catch (error) {
        failure = error;
      }
    }
    if (this.heldKey) {
      try {
        this.emit({ type: "keyUp", key: this.heldKey.key });
        this.heldKey = null;
      } catch (error) {
        failure ||= error;
      }
    }
    if (failure) throw failure;
  }
  pressRule(rule) {
    if (rule.action === "hold") {
      if (this.heldKey) return;
      // Register BEFORE dispatch: even a throwing driver may have sent down.
      this.heldKey = {
        key: rule.key,
        trigger: rule.trigger,
        until: this.now() + rule.durationMs,
      };
      this.emit({ type: "keyDown", key: rule.key });
    } else if (rule.action === "click")
      this.emit({
        type: "click",
        point: this.point,
        ...(rule.button ? { button: rule.button } : {}),
      });
    else if (rule.action === "key") this.emit({ type: "key", key: rule.key });
  }
  pause(reason = "paused") {
    const wasOff = this.phase === "off";
    this.phase = wasOff ? "off" : "paused";
    this.reason = reason;
    this.calibration = null;
    try {
      this.release();
    } finally {
      this.reset();
    }
  }
  close() {
    try {
      this.pause("closed");
    } finally {
      this.phase = "off";
      this.rule = null;
    }
  }
  tick() {
    if (this.heldKey && this.now() >= this.heldKey.until) {
      this.emit({ type: "keyUp", key: this.heldKey.key });
      this.heldKey = null;
    }
    if (this.phase === "calibrating" && this.now() >= this.calibration.until)
      this.finishCalibration();
    if (this.phase === "active" && this.now() - this.lastAt > MAX_AGE_MS)
      this.pause("stale-frame");
  }
  offer(value, at) {
    if (!["preview", "calibrating", "active"].includes(this.phase))
      return false;
    const age = this.now() - at;
    if (
      !Number.isFinite(at) ||
      at <= this.lastAt ||
      age < 0 ||
      age > MAX_AGE_MS
    ) {
      if (this.phase === "active") this.pause("stale-frame");
      return false;
    }
    const hands = value?.hands;
    const hand = hands?.length === 1 ? hands[0] : null;
    if (
      !hand ||
      ![hand.x, hand.y, hand.confidence].every(Number.isFinite) ||
      hand.confidence < 0.65 ||
      hand.x < 0 ||
      hand.x > 1 ||
      hand.y < 0 ||
      hand.y > 1
    ) {
      if (this.phase === "active")
        this.pause(hands?.length > 1 ? "multiple-hands" : "lost-hand");
      else this.reset();
      return false;
    }
    const raw = { x: this.rule.mirror ? hand.x : 1 - hand.x, y: hand.y };
    if (
      this.phase === "active" &&
      this.raw &&
      Math.hypot(raw.x - this.raw.x, raw.y - this.raw.y) > 0.4
    ) {
      this.pause("hand-jump");
      return false;
    }
    const dt = clamp(at - this.lastAt, 1, 80);
    this.lastAt = at;
    this.goodFrames++;
    this.raw = raw;
    if (this.phase === "calibrating") {
      if (this.calibration.points.length < 100)
        this.calibration.points.push(raw);
      this.tick();
      return true;
    }
    const r = this.range,
      b = this.region;
    const target = {
      x: b.x + clamp((raw.x - r.x) / r.width, 0, 1) * (b.width - 1),
      y: b.y + clamp((raw.y - r.y) / r.height, 0, 1) * (b.height - 1),
    };
    // A speed-adaptive low-pass filter: small jitter is smoothed; a deliberate
    // fast slice follows the newest position, never replays historical points.
    if (this.point) {
      const speed =
        Math.hypot(target.x - this.point.x, target.y - this.point.y) / dt;
      const alpha = 1 - Math.exp(-dt / (speed > 1.2 ? 7 : 24));
      target.x = this.point.x + alpha * (target.x - this.point.x);
      target.y = this.point.y + alpha * (target.y - this.point.y);
    }
    this.point = { x: Math.round(target.x), y: Math.round(target.y) };
    const continuous = this.rule.trigger === "continuous";
    if (this.heldKey && hand.gesture !== this.heldKey.trigger) {
      this.emit({ type: "keyUp", key: this.heldKey.key });
      this.heldKey = null;
    }
    const pressed = continuous
      ? this.phase === "active"
      : hand.gesture === this.rule.trigger;
    const extraPressed = this.rule.extras?.some(
      (r) => hand.gesture === r.trigger,
    );
    if (!pressed) {
      this.released = true;
      this.pressFrames = 0;
      this.pressed = false;
      if (
        this.phase === "active" &&
        (this.held || (this.heldKey && hand.gesture !== this.heldKey.trigger))
      )
        this.release();
    } else this.pressFrames++;
    if (this.phase !== "active") {
      this.pressed = pressed || !!extraPressed;
      for (const [i, r] of (this.rule.extras || []).entries()) {
        this.extraState[i].pressed = hand.gesture === r.trigger;
        if (!this.extraState[i].pressed) this.extraState[i].released = true;
      }
      return true;
    }
    // Keyboard-only bindings do not move the mouse. Preview never emits input.
    if (!["key", "hold"].includes(this.rule.action))
      this.emit({ type: "move", point: this.point, dragging: this.held });
    if (pressed && !this.pressed && this.released && this.pressFrames >= 2) {
      this.pressed = true;
      if (this.rule.action === "drag") {
        this.held = true;
        this.emit({ type: "down", point: this.point });
      } else this.pressRule(this.rule);
    }
    for (const [i, r] of (this.rule.extras || []).entries()) {
      const s = this.extraState[i];
      if (hand.gesture !== r.trigger) {
        s.pressed = false;
        s.frames = 0;
        s.released = true;
      } else if (++s.frames >= 2 && !s.pressed && s.released) {
        s.pressed = true;
        this.pressRule(r);
      }
    }
    return true;
  }
}
module.exports = {
  MotionSession,
  mapping,
  rectangle,
  sameTarget,
  MAX_AGE_MS,
  keys,
};
