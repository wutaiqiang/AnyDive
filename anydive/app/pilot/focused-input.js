// Omit only an explicitly named focus-preparation click, never a caret move,
// activation or submission. The native binding stays in this admitted batch;
// it is neither model authority nor a persistent promise of focus.
function preparation(steps) {
  const target = require("./focus-navigation").targetFor(steps.target);
  const first = steps[0];
  return target?.role === "textfield" &&
    first?.action === "click" &&
    !first.relative &&
    !first.focusAnchor &&
    [first.x, first.y].every(
      (n) => Number.isInteger(n) && n >= 0 && n <= 1000,
    ) &&
    ["paste", "type"].includes(steps[1]?.action) &&
    steps
      .slice(2)
      .every((step) => ["inspect", "observe"].includes(step.action)) &&
    steps.every((step) => !step.deletion)
    ? target
    : null;
}

function verifiedContext(cycle, frame) {
  const row = cycle?.memory.rows.at(-1);
  return !!(
    cycle &&
    !cycle.pending &&
    !cycle.needsRepair &&
    row?.status === "verified" &&
    !row.partial &&
    row.revision === cycle.token.revision &&
    row.observedFrame === frame.frame &&
    (row.displayId == null || row.displayId === frame.displayId) &&
    (row.source == null || row.source === frame.lane) &&
    (row.observedApp || row.app) &&
    require("./task-state").appMatch(row.observedApp || row.app, frame.app) ===
      true
  );
}

function omitClick(input, steps, platform) {
  const { normalizeCommands, planBatch } = require("./dsl");
  const commands = normalizeCommands(input)
    .split("\n")
    .filter((_, index) => index !== steps[0].line - 1)
    .join("\n");
  const plan = planBatch(commands, platform);
  return { commands: plan.commands || commands, steps: plan.steps };
}

const policy =
  'Once the requested chat/destination and its current editable focus are established, paste the draft directly: do not add a click, Tab or localization vote merely to prepare focus again. Reuse fresh native focus evidence, not the app\'s usual auto-focus behavior. If a click is ONLY to focus a named exposed field before typing, use target "textfield:EXACT LABEL"; this opts into omitting that click when the same field already has native focus. Never use that target syntax for caret placement, selection or activation. Preserve existing drafts, inspect the pasted content at the correct destination, then send separately. Changed app/chat, a modal or missing focus requires local repair, not blind input or restarting completed work.';

module.exports = { preparation, verifiedContext, omitClick, policy };
