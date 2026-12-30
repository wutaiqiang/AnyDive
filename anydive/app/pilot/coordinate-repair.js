// Recover a semantic target, NOT a guessed pixel conversion. The placeholder
// below is used only for whole-envelope syntax checking and is never exposed
// to the locator or returned as executable input.
const { normalizeCommands, planBatch } = require("./dsl");
const { verifiedPoint } = require("./grounding");
async function repairCoordinate({
  input,
  error,
  platform,
  claim,
  ground,
  signal,
}) {
  if (
    error?.code !== "coordinate-range" ||
    !["click", "double", "right"].includes(error.action)
  )
    return null;
  const rows = normalizeCommands(input)
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const index = error.line - 1;
  const match =
    /^(click|double|right) ([+-]?\d+(?:\.\d+)?),([+-]?\d+(?:\.\d+)?)$/u.exec(
      rows[index] || "",
    );
  if (!match) return null;
  const original = { x: Number(match[2]), y: Number(match[3]) };
  const checked = [...rows];
  checked[index] = `${match[1]} 0,0`;
  let candidate;
  try {
    candidate = planBatch(checked.join("\n"), platform);
  } catch {
    return null;
  }
  // Narrow to one independently identifiable target on THIS frame. Do not
  // repair malformed tails, multiple pointers, field-input chains or deletion
  // batches. Those require a corrected full proposal through the normal path.
  if (
    !candidate.steps.target ||
    candidate.steps[0]?.action !== match[1] ||
    candidate.steps[0].deletion ||
    candidate.steps
      .slice(1)
      .some((s) => !["inspect", "observe"].includes(s.action)) ||
    candidate.discarded ||
    !claim()
  )
    return null;
  signal?.throwIfAborted();
  let result;
  try {
    result = await ground(rows.join("\n"));
  } catch (failure) {
    signal?.throwIfAborted();
    return null;
  }
  signal?.throwIfAborted();
  if (!verifiedPoint(result)) return null;
  rows[index] = `${match[1]} ${Math.round(result.x)},${Math.round(result.y)}`;
  const commands = rows.join("\n");
  return {
    commands,
    plan: planBatch(commands, platform),
    grounding: { ...result, original, repair: "coordinate-range" },
  };
}
module.exports = { repairCoordinate };
