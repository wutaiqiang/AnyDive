const compact = { width: 360, height: 62 };
const { geometry: orb } = require("./orb-composer");
// Keep a usable input field. macOS scrolls its control strip at narrow widths;
// other platforms can still supply their measured intrinsic minimum.
// The display work area, not an arbitrary design width, is the visible limit.
const limits = { min: 360, max: 32768 };

class BarBounds {
  place(area, current, height, settings = false, mode, callWidth, width) {
    const base = settings
      ? 480
      : mode === "orb"
        ? orb.width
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
    if (mode === "orb" && !settings) resolved = Math.min(area.width, orb.width);
    else if (settings)
      resolved = Math.min(
        area.width,
        Math.max(420, Math.min(limits.max, width?.preferred || 480)),
      );
    else {
      // A call has its own resize handle; the compact preferred width must
      // not leak into the video panel.
      const wanted = Math.max(
        Number.isFinite(width?.preferred) &&
          width.preferred > 0 &&
          !Number.isFinite(callWidth)
          ? width.preferred
          : base,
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
    if (mode === "orb" && !settings) height = orb.height;
    height = Math.min(
      area.height,
      // Keep automatic content growth bounded, but an explicit resize may
      // use the display work area just as an explicit width already can.
      width?.manualHeight === true ? area.height : 670,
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
