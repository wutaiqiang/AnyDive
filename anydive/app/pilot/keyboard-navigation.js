const { describe, navigationSteps } = require("./action-semantics");

// Local feedback for the existing eye -> planner loop, not another LLM or
// fixed delay. A changed screenshot can be an animation, not a focus ring.
// Counts bound exploration; they never certify the requested target.
class KeyboardNavigation {
  constructor() {
    this.current = null;
  }
  before(steps) {
    if (!navigationSteps(steps).length || !this.current) return null;
    if (this.current.attempts >= 4 || this.current.misses >= 2)
      return {
        code: "keyboard-navigation-limit",
        reason:
          "Keyboard navigation has not established the requested target. Stop cycling Tab/app switches; inspect the focused control and use a verified visible target or switch NAME. No blind Enter/Space, typing or settings changes.",
      };
    if (this.current.pending)
      return {
        code: "keyboard-navigation-unobserved",
        reason:
          "Observe a fresh frame after the last navigation key before sending another. A dispatched Tab does not prove focus or task completion.",
      };
    return null;
  }
  sent(steps, { frame } = {}) {
    const navigation = new Map(navigationSteps(steps).map((s) => [s.index, s]));
    steps.forEach((step, index) => {
      const nav = navigation.get(index);
      if (nav) {
        this.current = {
          kind: nav.kind,
          chord: nav.chord,
          dispatchedFrame: frame,
          attempts: (this.current?.attempts || 0) + 1,
          misses: this.current?.misses || 0,
          pending: true,
        };
      } else if (
        describe(step).input &&
        !["keydown", "keyup", "release", "focus"].includes(step.action) &&
        !step.focusAnchor
      ) {
        // A targeted alternative starts a new exploration episode. Passive
        // inspect/wait and focus restoration cannot reset a cycling budget.
        this.current = null;
      }
    });
  }
  observe({ frame, screenChanged } = {}) {
    if (!this.current?.pending) return;
    this.current = {
      ...this.current,
      pending: false,
      observedFrame: frame,
      screenChanged: screenChanged ?? null,
      misses: this.current.misses + (screenChanged === true ? 0 : 1),
    };
  }
  context() {
    if (!this.current) return undefined;
    return {
      ...this.current,
      policy:
        "Navigation is preparation, not proof of activation. Read the CURRENT focus ring/selection and foreground window; a changed screen may only be animation. For app switches confirm the intended app; for groups use that app's rules. Only then type/activate the verified requested control. Never infer success from key counts, reuse old focus, or test with Enter/Space. If focus is not observable, use a verified visible target instead. A focus-only request may finish after verifying that focus.",
    };
  }
}

module.exports = { KeyboardNavigation };
