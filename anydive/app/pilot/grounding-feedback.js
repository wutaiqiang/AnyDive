const { commandContext } = require("./grounding");

// Failure is a read-only handoff to the brain, not just a boolean veto. Never
// supply rejected coordinates as a fallback, raw model output or input text.
function groundingFeedback(result, commands, frame, attempt = 1) {
  const labels = [
    ...new Set(
      (result?.crops || [])
        .filter((row) => row.state === "point" && typeof row.label === "string")
        .map((row) => row.label.trim().slice(0, 80))
        .filter(Boolean),
    ),
  ].slice(0, 4);
  const unavailable =
    result?.unavailable === true ||
    ((result?.budgetReason === "deadline" || result?.failed > 0) &&
      !(result?.found > 0)) ||
    (result?.crops?.length > 0 &&
      result.crops.every((row) => ["error", "cancelled"].includes(row.state)));
  const reason = unavailable
    ? "observer-unavailable"
    : result?.rejection ||
      (result?.found > 0 ? "unconfirmed-target" : "target-not-established");
  const context = commandContext(commands);
  return {
    frame,
    reason,
    recovery: attempt >= 2 ? "clarify-or-alternative" : "fresh-evidence",
    ...(context.target && { target: context.target }),
    ...(context.expectation && { expectation: context.expectation }),
    ...(context.clickPurpose && { clickPurpose: context.clickPurpose }),
    ...(context.clickPurpose === "keyboard-navigation" &&
      !context.target && { missingStepTarget: true }),
    ...(labels.length && { candidateLabels: labels }),
    policy:
      (unavailable
        ? "The observer was unavailable, NOT evidence that the target is absent. "
        : "") +
      (context.clickPurpose === "keyboard-navigation" && !context.target
        ? "The click before keyboard navigation did not name its immediate pane/control. Supply target and expect metadata for THIS prerequisite, not the overall task landmark. Do not click a photo/link merely because the goal mentions reading from it. If focus is already established, omit the preparatory click; otherwise inspect the intended pane and choose a visibly safe supported focus method. "
        : "") +
      (attempt >= 2
        ? "The independent click retry budget is exhausted. Use this repair turn to ask one specific target question or choose a deterministic non-click route with its prerequisites checked; do not propose more coordinates. "
        : "") +
      "No click was sent; these are disputed observations on the prior frame, not executable targets. Preserve verified task progress. On the NEW image identify the immediate control (search field/result/chat/composer/menu), add target and expect metadata, or use a supplied deterministic shortcut after checking its prerequisites. Do not restart completed work or try the rejected points. Inspect a useful detail or ask one specific question only if the target remains ambiguous.",
  };
}

// A focus move, scroll, Tab, or clipboard copy is not a replacement for a
// withheld target action. Dispatch alone is still not proof of the outcome;
// callers with independent step review must wait for that review as well.
function groundingReplacement(steps, grounded) {
  return steps.some((step) => {
    if (["click", "double", "right"].includes(step.action))
      return grounded === true && !step.focusAnchor;
    if (["type", "paste", "open", "open_url", "switch"].includes(step.action))
      return true;
    return (
      ["press", "hotkey"].includes(step.action) &&
      !/^(?:tab|shift\+tab|left|right|up|down|pageup|pagedown|home|end|meta\+c|ctrl\+c)$/u.test(
        step.text || "",
      )
    );
  });
}
module.exports = { groundingFeedback, groundingReplacement };
