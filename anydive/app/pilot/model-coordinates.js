// Project native telemetry for models without changing the authoritative
// receipt or capture used by execution, verification, audit and replay.
function frameMeta(meta = {}) {
  const { displayBounds, scaleFactor, ...result } = meta;
  return result;
}
function receiptView(receipt) {
  if (
    !receipt?.pointer ||
    receipt.pointer.coordinate_system === "normalized_1000"
  )
    return receipt;
  const { bounds, target, cursorBefore, cursorAfter, ...pointer } =
    receipt.pointer;
  const normalized = (point) => {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !point.every(Number.isFinite) ||
      !bounds ||
      ![bounds.x, bounds.y, bounds.width, bounds.height].every(
        Number.isFinite,
      ) ||
      bounds.width <= 0 ||
      bounds.height <= 0
    )
      return null;
    const x = (point[0] - bounds.x) / bounds.width;
    const y = (point[1] - bounds.y) / bounds.height;
    // Outside this receipt's selected display is not an in-view target.
    return x >= 0 && x <= 1 && y >= 0 && y <= 1
      ? [Math.round(x * 1000), Math.round(y * 1000)]
      : null;
  };
  return {
    ...receipt,
    pointer: {
      ...pointer,
      coordinate_system: "normalized_1000",
      ...(cursorBefore && { cursorBefore: normalized(cursorBefore) }),
      ...(cursorAfter && { cursorAfter: normalized(cursorAfter) }),
    },
  };
}
module.exports = { frameMeta, receiptView };
