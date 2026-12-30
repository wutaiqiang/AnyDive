const { createHash } = require("node:crypto");
// Called with host-acquired, same-frame AX controls, never model-provided IDs.
// Identity is local to the observed window/control lifetime. Ambiguity yields
// no identity, not an invented semantic grouping or permission to execute.
function bind(steps, controls = []) {
  for (const step of steps) {
    delete step.controlIdentity;
    const candidates = controls.filter((row) => {
      if (!row?.window || !row.id) return false;
      if (
        step.action === "activate" ||
        require("./focus-navigation").isFocusNavigation(step)
      ) {
        const target =
          step.action === "activate"
            ? require("./structured-actions").controlTarget(step.text)
            : require("./focus-navigation").targetFor(step.text);
        return target && row.role === target.role && row.name === target.name;
      }
      return (
        ["click", "double", "right"].includes(step.action) &&
        [row.left, row.top, row.w, row.h, step.x, step.y].every(
          Number.isFinite,
        ) &&
        row.w > 0 &&
        row.h > 0 &&
        step.x >= row.left &&
        step.x < row.left + row.w &&
        step.y >= row.top &&
        step.y < row.top + row.h
      );
    });
    if (candidates.length !== 1) continue;
    const row = candidates[0];
    step.controlIdentity = createHash("sha256")
      .update(JSON.stringify([row.window, row.id, row.role]))
      .digest("hex")
      .slice(0, 32);
  }
}
module.exports = { bind };
