// Shared by local shortcuts and planned input. This receipt means dispatched,
// never that the page moved. Keep the actual global DIP target on every path.
async function dispatchScroll(driver, step, target, bounds, receipt) {
  const dy = step.dy,
    dx = step.dx ?? 0;
  if (
    !Number.isInteger(dy) ||
    !Number.isInteger(dx) ||
    ![
      target?.x,
      target?.y,
      bounds?.x,
      bounds?.y,
      bounds?.width,
      bounds?.height,
    ].every(Number.isFinite) ||
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    target.x < bounds.x ||
    target.x >= bounds.x + bounds.width ||
    target.y < bounds.y ||
    target.y >= bounds.y + bounds.height
  )
    throw Error("Invalid scroll target or delta.");
  const point = { x: target.x, y: target.y };
  const scroll = (receipt.scroll = {
    state: "attempted",
    bounds: { ...bounds },
    target: [point.x, point.y],
    normalized: [
      Math.round((1000 * (point.x - bounds.x)) / bounds.width),
      Math.round((1000 * (point.y - bounds.y)) / bounds.height),
    ],
    delta: [dy, dx],
  });
  try {
    const pid = driver.active?.();
    if (Number.isSafeInteger(pid) && pid > 0) {
      scroll.foregroundPid = pid;
      scroll.externalForeground = pid !== process.pid;
    }
  } catch {} // Optional observation must never authorize or block input.
  try {
    const native = await driver.scroll(dy, dx, point);
    scroll.native = require("./pilot/pointer-receipt").scrollNative(native);
    scroll.state = "dispatched";
  } catch (error) {
    // A native API may throw after posting input. Never automatically replay.
    scroll.state =
      error.code === "scroll-native-invalid" ? "rejected" : "uncertain";
    scroll.native = require("./pilot/pointer-receipt").scrollNative(
      error.scrollNative,
    );
    throw error;
  }
  return scroll;
}
module.exports = { dispatchScroll };
