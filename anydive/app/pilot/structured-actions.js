// Typed execution interfaces. No model-supplied JS, selectors or shell code.
const mediaActions = new Set([
  "media_pause",
  "media_play",
  "media_seek",
  "media_volume",
]);
const isStructured = (step) =>
  step?.action === "activate" ||
  mediaActions.has(step?.action) ||
  require("./focus-navigation").isFocusNavigation(step);
function controlTarget(text) {
  if (typeof text !== "string" || text.length > 180) return null;
  const match =
    /^(button|link|tab|menuitem|checkbox|radio|switch|row):(.+)$/u.exec(text);
  if (!match || /[\p{Cc}\p{Cf}]/u.test(match[2])) return null;
  return { role: match[1], name: match[2].trim() };
}
class StructuredActions {
  constructor({
    access,
    browser,
    foreground,
    context,
    clock = () => performance.now(),
  }) {
    Object.assign(this, { access, browser, foreground, context, clock });
  }
  async run(step, { signal, check, dispatch, pressKey, previousBinding }) {
    signal.throwIfAborted();
    check();
    if (mediaActions.has(step.action)) {
      return (
        this.browser?.act(step, { signal, check, dispatch }) ?? {
          status: "not-dispatched",
          route: "browser-dom",
          failureKind: "unavailable",
          reason:
            "Browser interface unavailable; use a visible player control.",
        }
      );
    }
    const target = controlTarget(step.text);
    const navigation = require("./focus-navigation").isFocusNavigation(step);
    if (!navigation && !target)
      throw Error("Invalid structured control target.");
    const identity = JSON.stringify(this.foreground?.()),
      scope = this.context?.();
    const current = () => {
      signal.throwIfAborted();
      check();
      return (
        identity === JSON.stringify(this.foreground?.()) &&
        scope === this.context?.()
      );
    };
    const unavailable = (reason, failureKind) => ({
      status: "not-dispatched",
      route: "accessibility",
      reason,
      failureKind,
    });
    if (navigation) {
      if (
        previousBinding &&
        (previousBinding.identity !== identity ||
          previousBinding.scope !== scope)
      )
        return unavailable(
          "Application/context changed between focus stages; preserve the executed prefix and inspect the remaining workflow.",
          "stale-context",
        );
      const result = await require("./focus-navigation").navigate(step, {
        access: this.access,
        current,
        signal,
        pressKey,
        clock: this.clock,
        previousBinding,
      });
      if (result.focusBinding)
        Object.assign(result.focusBinding, { identity, scope });
      return result;
    }
    const snapshot = await this.access?.run("snapshot", { signal });
    if (!current())
      return unavailable(
        "Foreground/context changed; inspect the current target.",
        "stale-context",
      );
    const matches =
      snapshot?.controls?.filter(
        (row) => row.role === target.role && row.name === target.name,
      ) || [];
    if (matches.length !== 1)
      return unavailable(
        matches.length
          ? "Control name is ambiguous; use its visible context."
          : "Control not exposed by this app; use keyboard or visual targeting.",
        matches.length ? "ambiguous" : "unavailable",
      );
    const request = { window: snapshot.window, control: matches[0], signal };
    if (!(await this.access.run("matches", request)) || !current())
      return unavailable(
        "Control changed before dispatch; obtain a fresh target.",
        "stale-target",
      );
    await dispatch();
    const result = await this.access.run("activate", request);
    current();
    return {
      route: "accessibility",
      status: result?.status || "unknown",
      ...(result?.status === "not-dispatched" && {
        failureKind: "unavailable",
      }),
      reason:
        result?.status === "dispatched"
          ? "AX action dispatched; verify the resulting application state."
          : result?.status === "not-dispatched"
            ? "The control does not support AXPress; use a different interface."
            : "AX result is unknown; inspect before any replay.",
    };
  }
  async matchesFocus(binding, { signal, check }) {
    signal.throwIfAborted();
    check();
    const current = () =>
      binding?.identity === JSON.stringify(this.foreground?.()) &&
      binding.scope === this.context?.();
    if (!current()) return false;
    const state = await this.access?.run("focusState", {
      window: binding.window,
      control: binding.control,
      signal,
    });
    signal.throwIfAborted();
    check();
    return (
      current() &&
      state?.window === binding?.window &&
      state.targetFocused === true
    );
  }
  async focusedInput(target, { point, bounds, app, signal, check }) {
    // A bounded read-only probe, not navigation. Do not press Tab/click to
    // make this optimization succeed. The executor rechecks the returned
    // binding under its input lease immediately before every text dispatch.
    signal.throwIfAborted();
    check();
    if (target?.role !== "textfield" || !bounds) return null;
    const foreground = this.foreground?.();
    const name =
      typeof foreground === "string"
        ? foreground
        : foreground?.name || foreground?.app;
    // Do not bind a different application's already-focused field if the
    // foreground changed after the independently reviewed screenshot.
    if (require("./task-state").appMatch(app, name) !== true) return null;
    const identity = JSON.stringify(foreground),
      scope = this.context?.();
    const current = () => {
      signal.throwIfAborted();
      check();
      return (
        identity === JSON.stringify(this.foreground?.()) &&
        scope === this.context?.()
      );
    };
    const snapshot = await this.access?.run("snapshot", { signal });
    if (!current()) return null;
    const items = require("../controls/map").controlMap(snapshot, bounds);
    const names = items.filter(
      (row) => row.role === target.role && row.name === target.name,
    );
    const hit = require("../controls/map").hit(items, point?.x, point?.y);
    if (names.length !== 1 || hit !== names[0]) return null;
    const binding = { ...hit.target, identity, scope };
    if (!(await this.matchesFocus(binding, { signal, check })) || !current())
      return null;
    return binding;
  }
}
module.exports = {
  StructuredActions,
  mediaActions,
  isStructured,
  controlTarget,
};
