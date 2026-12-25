const compact = { width: 360, height: 62 };
// Every visible control in the command bar plus a readable text field must
// fit. The renderer measures the real intrinsic width; these bounds only keep
// a malformed or stale request from producing an unusable window.
const limits = { min: 360, max: 900 };

class BarBounds {
  place(area, current, height, settings = false, mode, callWidth, width) {
    const base = settings
      ? 480
      : mode === "orb"
        ? 64
        : Number.isFinite(callWidth)
          ? Math.max(398, callWidth)
          : mode === "composer"
            ? 720
            : mode === "activity"
              ? 466
              : mode === "replies"
                ? compact.width + 118
                : mode === "mac"
                  ? compact.width + 38
                  : compact.width;
    // Settings have a separate preference; the orb always owns its footprint.
    let resolved;
    if (mode === "orb" && !settings) resolved = Math.min(area.width, 64);
    else if (settings)
      resolved = Math.min(
        area.width,
        Math.max(420, Math.min(limits.max, width?.preferred || 480)),
      );
    else {
      // A call has its own resize handle; the compact preferred width must
      // not leak into the video panel.
      const wanted = Math.max(
        base,
        Number.isFinite(width?.min) ? width.min : 0,
        !Number.isFinite(callWidth) && Number.isFinite(width?.preferred)
          ? width.preferred
          : 0,
      );
      resolved = Math.max(
        Math.min(limits.min, area.width),
        Math.min(wanted, Math.min(limits.max, area.width)),
      );
    }
    if (mode === "orb" && !settings) height = 64;
    height = Math.min(
      area.height,
      670,
      Math.max(compact.height, Math.ceil(height)),
    );
    if (!current) {
      this.center = area.x + area.width / 2;
      this.top = area.y + 12;
    } else if (current.x !== this.last?.x || current.y !== this.last?.y) {
      this.center = current.x + current.width / 2;
      this.top = current.y;
    }
    const x = Math.max(
      area.x,
      Math.min(
        Math.round(this.center - resolved / 2),
        area.x + area.width - resolved,
      ),
    );
    const y = Math.max(
      area.y,
      Math.min(this.top, area.y + area.height - height),
    );
    this.last = { x, y, width: resolved, height };
    return this.last;
  }
}
module.exports = { compact, limits, BarBounds };
