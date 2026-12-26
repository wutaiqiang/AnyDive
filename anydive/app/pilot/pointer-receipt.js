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
function scrollNative(value) {
  if (!value || value.builder !== "quartz-fixed" || value.units !== "pixel")
    return;
  const pair = (v, limit) =>
    Array.isArray(v) &&
    v.length === 2 &&
    v.every((n) => Number.isFinite(n) && Math.abs(n) <= limit)
      ? v.map(Math.round)
      : undefined;
  const pointDelta = pair(value.pointDelta, 10000),
    location = pair(value.location, 1000000);
  if (
    !pointDelta ||
    !location ||
    ![1, 2].includes(value.wheelCount) ||
    !Number.isSafeInteger(value.eventType) ||
    value.eventType < 0 ||
    value.eventType > 255 ||
    !Number.isSafeInteger(value.flags) ||
    value.flags < 0 ||
    value.flags > 0xffffffff ||
    ![0, 1].includes(value.tap)
  )
    return;
  return {
    builder: "quartz-fixed",
    units: "pixel",
    wheelCount: value.wheelCount,
    eventType: value.eventType,
    pointDelta,
    location,
    flags: value.flags,
    // Keep historical session-tap receipts readable alongside HID receipts.
    tap: value.tap,
  };
}
function scrollReceipt(value) {
  const pointer = pointerReceipt(value);
  if (
    !pointer ||
    !Array.isArray(value.delta) ||
    value.delta.length !== 2 ||
    !value.delta.every((n) => Number.isFinite(n) && Math.abs(n) <= 10000)
  )
    return;
  const native = scrollNative(value.native);
  return {
    ...pointer,
    delta: value.delta.map(Math.round),
    ...(native && { native }),
  };
}
module.exports = { pointerReceipt, scrollReceipt, scrollNative };
