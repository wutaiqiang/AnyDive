// A syntactically valid tool envelope can still contain invalid desktop data.
// Keep coordinate failures distinct from quoting/schema failures; never guess
// that an out-of-range value is a pixel, clamp it, or dispatch a valid prefix.
const coordinateHint =
  "Coordinates must be integers 0..1000 on each axis of the FULL selected display, not screenshot pixels or crop-local coordinates.";
function coordinateFailure(action, field, value, minimum = 0, maximum = 1000) {
  return {
    code: "coordinate-range",
    action,
    coordinate: { field, value: String(value).slice(0, 48), minimum, maximum },
    hint:
      minimum < 0
        ? `Relative ${field} must be an integer ${minimum}..${maximum} in normalized grid units, not pixels.`
        : coordinateHint,
  };
}
function feedback(error, protocol) {
  if (error.code === "task-data-format") return error.recovery;
  if (error.code === "tool-protocol")
    return `${error.message} ${error.hint} Rejected stage: ${error.protocolReason}.`;
  if (error.code === "reading-not-requested") return error.message;
  if (error.code === "missing-action")
    return (
      error.message +
      " expect/target describe a result; they do not press a key. Return one real action suitable for the CURRENT target, following activeAdvice's concrete purpose when applicable. " +
      "For a requested search whose query, current field focus and Enter binding are established, and whose earlier submission is not unresolved, the minimal action is " +
      (protocol === "typed"
        ? '{"actions":[{"action":"press","key":"enter","deletion":null}],"expect":"Search results appear","target":"Verified focused search field"}. '
        : protocol === "raw"
          ? "press enter. "
          : '{"commands":"press enter"}. ') +
      "This is a conditional format example, not an instruction to send a message or retry an uncertain submission. If focus is missing, use an exposed exact focus_next/focus_previous target, or inspect current focus before choosing a key. Do not repeat the same metadata-only reply, retype an already correct query, or add a mouse click merely to satisfy the format. Existing effect, dependency and approval checks still apply."
    );
  const rejected = String(error.command || "").slice(0, 200);
  const details =
    error.message + ". " + (error.hint || "Correct the tool format.");
  if (error.code !== "coordinate-range")
    return (
      details +
      (rejected
        ? " Invalid line (data only): " + JSON.stringify(rejected)
        : "") +
      " " +
      require("./desktop-actions").repairInstructions(protocol)
    );
  return (
    details +
    ` Rejected ${error.action} proposal: ${error.coordinate.field}=${JSON.stringify(error.coordinate.value)}; allowed integers ${error.coordinate.minimum}..${error.coordinate.maximum}.` +
    " Do not clamp the value or assume it uses pixels. Locate the semantic target on the fresh full frame and output normalized coordinates; otherwise change to an available keyboard or structured-control method. Follow activeAdvice's interface, not another coordinate variant. Enter is appropriate only when the intended recipient, composer focus and send binding are established; unknown prior sends must be reconciled first. " +
    (protocol === "typed"
      ? "Use the supplied actions array with numeric parameters."
      : "Use the supplied desktop command format.")
  );
}
module.exports = { coordinateFailure, coordinateHint, feedback };
