// A local, evidence-driven keyboard microcycle, not a second planner. The
// model names a visible control and direction; it never supplies a Tab count.
const { setTimeout: delay } = require("node:timers/promises");
const actions = new Set(["focus_next", "focus_previous"]);
const isFocusNavigation = (step) => actions.has(step?.action);
function targetFor(text) {
  if (typeof text !== "string" || text.length > 180) return null;
  const match =
    /^(button|link|tab|menuitem|checkbox|radio|switch|row|textfield):(.+)$/u.exec(
      text,
    );
  if (!match || /[\p{Cc}\p{Cf}]/u.test(match[2]) || !match[2].trim())
    return null;
  return { role: match[1], name: match[2].trim() };
}
// This is permission to keep a predicted suffix, not proof it may dispatch.
// Executor rechecks the exact bound native focus immediately before input.
function continuation(step) {
  return (
    ["type", "paste"].includes(step.action) ||
    (["press", "hotkey"].includes(step.action) &&
      /^(?:enter|space|(?:meta|ctrl)\+a)$/u.test(step.text || ""))
  );
}
async function navigate(
  step,
  {
    access,
    current,
    signal,
    pressKey,
    previousBinding,
    clock = () => performance.now(),
    wait = delay,
    maxSteps = 8,
    maxMs = 1500,
    settleMs = 120,
  } = {},
) {
  const target = targetFor(step.text);
  if (!target) throw Error("Invalid keyboard focus target.");
  const started = clock(),
    trace = [];
  let count = 0,
    binding;
  const check = () => {
    signal.throwIfAborted();
    return current();
  };
  const result = (status, reason, failureKind, state) => ({
    route: "accessibility-focus",
    status,
    reason,
    failureKind,
    keyCount: count,
    durationMs: Math.round(clock() - started),
    trace,
    ...(status === "verified" && { focusBinding: binding }),
    ...(state && {
      evidence: {
        source: "native-ax-focus",
        observedAt: state.observedAt,
        detail:
          status === "verified"
            ? "Native focused element matches the bound target control."
            : reason,
      },
    }),
  });
  const stale = () =>
    result(
      count ? "unknown" : "not-dispatched",
      "Application/context changed during focus navigation; inspect the current view or use another interface.",
      "stale-context",
    );
  if (!check()) return stale();
  const snapshot = await access?.run("snapshot", { signal });
  if (!check()) return stale();
  if (
    previousBinding &&
    (snapshot?.window !== previousBinding.window ||
      !snapshot?.controls?.some(
        (row) =>
          row.id === previousBinding.control.id &&
          row.role === previousBinding.control.role,
      ))
  )
    return result(
      "not-dispatched",
      "The window or previous control changed between focus stages. Preserve the executed prefix and inspect the remaining workflow; no next-stage input was sent.",
      "stale-context",
    );
  const matches =
    snapshot?.controls?.filter(
      (r) => r.role === target.role && r.name === target.name,
    ) || [];
  if (!snapshot?.window || matches.length !== 1)
    return result(
      "not-dispatched",
      matches.length
        ? "Focus target is ambiguous; use its visible context or another interface."
        : "Focus target is not exposed; use a shortcut or visual targeting.",
      matches.length ? "ambiguous" : "unavailable",
    );
  binding = { window: snapshot.window, control: matches[0] };
  const read = async () => {
    const state = await access.run("focusState", { ...binding, signal });
    if (!check()) return null;
    return state?.window === binding.window &&
      typeof state.focusedId === "string" &&
      state.focusedId &&
      Number.isFinite(state.observedAt) &&
      typeof state.targetFocused === "boolean" &&
      typeof state.canTab === "boolean"
      ? state
      : null;
  };
  let state = await read();
  const visited = new Set();
  while (true) {
    if (!check()) return stale();
    if (!state)
      return result(
        count ? "unknown" : "not-dispatched",
        "Native focus evidence unavailable; inspect locally or choose another interface.",
        "unavailable",
      );
    if (state.targetFocused)
      return result("verified", "Target focus verified.", undefined, state);
    if (!state.canTab)
      return result(
        count ? "incomplete" : "not-dispatched",
        "Tab may edit this surface instead of navigating; use a shortcut or visual target.",
        "unavailable",
        state,
      );
    if (visited.has(state.focusedId))
      return result(
        "incomplete",
        "Focus returned to a previously visited control; choose a different direction or interface.",
        "unavailable",
        state,
      );
    if (count >= maxSteps || clock() - started >= maxMs)
      return result(
        count ? "incomplete" : "not-dispatched",
        "Local focus search reached its step/time budget; retain the new focus and decide whether to continue from here or choose another route.",
        count ? "transient" : "unavailable",
        state,
      );
    visited.add(state.focusedId);
    const previous = state.focusedId;
    if (typeof pressKey !== "function")
      return result(
        "not-dispatched",
        "Keyboard navigation adapter unavailable.",
        "unavailable",
      );
    // Count conservatively: a thrown native post may already have sent the key.
    count++;
    await pressKey(step.action === "focus_previous" ? "shift+tab" : "tab");
    const postedAt = clock();
    do {
      state = await read();
      if (
        !state ||
        state.targetFocused ||
        state.focusedId !== previous ||
        clock() - postedAt >= settleMs ||
        clock() - started >= maxMs
      )
        break;
      await wait(15, undefined, { signal });
    } while (true);
    trace.push({
      step: count,
      state: !state
        ? "unavailable"
        : state.targetFocused
          ? "target"
          : state.focusedId !== previous
            ? "moved"
            : "unchanged",
      elapsedMs: Math.round(clock() - started),
    });
    if (state && !state.targetFocused && state.focusedId === previous)
      return result(
        "incomplete",
        "Tab produced no confirmed focus movement; use another route rather than repeating it.",
        "unavailable",
        state,
      );
  }
}
module.exports = { isFocusNavigation, targetFor, continuation, navigate };
