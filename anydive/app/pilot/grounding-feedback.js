const { commandContext } = require("./grounding");

// Failure is a read-only handoff to the brain, not just a boolean veto. Never
// supply rejected coordinates as a fallback, raw model output or input text.
function groundingFeedback(result, commands, frame) {
  const labels = [
    ...new Set(
      (result?.crops || [])
        .filter((row) => row.state === "point" && typeof row.label === "string")
        .map((row) => row.label.trim().slice(0, 80))
        .filter(Boolean),
    ),
  ].slice(0, 4);
  const reason =
    result?.rejection ||
    (result?.budgetReason === "deadline" || result?.failed > 0
      ? "observer-unavailable"
      : result?.found > 0
        ? "unconfirmed-target"
        : "target-not-established");
  const context = commandContext(commands);
  return {
    frame,
    reason,
    ...(context.target && { target: context.target }),
    ...(context.expectation && { expectation: context.expectation }),
    ...(labels.length && { candidateLabels: labels }),
    policy:
      "No click was sent; these are disputed observations on the prior frame, not executable targets. Preserve verified task progress. On the NEW image identify the immediate control (search field/result/chat/composer/menu), add target and expect metadata, or use a supplied deterministic shortcut after checking its prerequisites. Do not restart completed work or try the rejected points. Inspect a useful detail or ask one specific question only if the target remains ambiguous.",
  };
}
module.exports = { groundingFeedback };
