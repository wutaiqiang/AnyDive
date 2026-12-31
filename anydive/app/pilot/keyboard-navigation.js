const { describe, navigationSteps } = require("./action-semantics");

// Shared by both desktop protocols and supervision. This is route preference,
// not a new tool, input permission, focus receipt or automatic key injection.
const inputPolicy =
  "Default route order: an available authorized command/native/structured interface, then an explicit known keyboard operation, then grounded mouse input. A CLI is available only when an actual supplied tool exposes it; this desktop protocol provides no arbitrary shell/CLI. Never type invented shell commands into a terminal to bypass the supplied tools. Use current native controls or advertised browser interfaces for exact targets and read their results. Reuse verified foreground and control focus: when the requested search query is already in the focused search field and Enter is its known submit binding, press Enter once instead of locating/clicking the search icon or retyping the query. Do not add another lookup, focus step or click merely to follow the preference order. If focus must move, prefer focus_next/focus_previous with an exact exposed target; a raw Tab requires a fresh focus observation before Enter or text. Use mouse input when the reliable interface/shortcut is unavailable, has failed, or the action is inherently spatial; do not keep cycling keys just to avoid the mouse. Batch predictable actions until the next unknown target or observation boundary. This order never grants send/delete authority, proves focus or success, or permits replay of an uncertain effect.";
const advicePolicy =
  "Use the same interface-first, keyboard-second, mouse-last preference for recovery. In nextStep.purpose, name the concrete candidate action AND its prerequisite, not just 'use keyboard' or the strategy label. For example: if the intended search field is currently focused, its query is correct and no earlier submission is unresolved, press Enter once and check for results. If focus is unknown, identify the exact focus_next/focus_previous target or request a fresh focus observation; do not propose blind Tab then Enter. The fast planner must recheck these prerequisites and emit an actual action, not only expect/target metadata. Advice remains a candidate, never permission or a dispatch receipt; do not invent a CLI, shortcut or target.";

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

module.exports = { KeyboardNavigation, inputPolicy, advicePolicy };
