// Geometry only: never carry window titles, bundle paths, screenshots or keys
// through a click receipt. Dispatch is not proof of the requested GUI effect.
function pointerReceipt(value) {
  if (!value || typeof value !== "object") return;
  const pair = (p, normalized = false) =>
    Array.isArray(p) &&
    p.length === 2 &&
    p.every(
      (n) =>
        Number.isFinite(n) &&
        n >= (normalized ? 0 : -1000000) &&
        n <= (normalized ? 1000 : 1000000),
    )
      ? p.map(Math.round)
      : undefined;
  const bounds = value.bounds;
  const validBounds =
    bounds &&
    ["x", "y", "width", "height"].every(
      (k) => Number.isFinite(bounds[k]) && Math.abs(bounds[k]) <= 1000000,
    ) &&
    bounds.width > 0 &&
    bounds.height > 0;
  const state = ["attempted", "dispatched", "rejected", "uncertain"].includes(
    value.state,
  )
    ? value.state
    : undefined;
  if (
    !state ||
    !validBounds ||
    !pair(value.target) ||
    !pair(value.normalized, true)
  )
    return;
  return {
    state,
    normalized: pair(value.normalized, true),
    target: pair(value.target),
    bounds: Object.fromEntries(
      ["x", "y", "width", "height"].map((k) => [k, Math.round(bounds[k])]),
    ),
    cursorBefore: pair(value.cursorBefore),
    cursorAfter: pair(value.cursorAfter),
    ...(typeof value.externalForeground === "boolean" && {
      externalForeground: value.externalForeground,
    }),
    ...(Number.isSafeInteger(value.foregroundPid) &&
      value.foregroundPid > 0 && { foregroundPid: value.foregroundPid }),
  };
}
module.exports = { pointerReceipt };
