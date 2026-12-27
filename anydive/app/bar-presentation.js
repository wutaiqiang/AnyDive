// Window presentation only: never restart a call, microphone, model or task.
// The main process owns the native footprint; hiding HTML alone is not enough.
const { geometry: orb, contains } = require("./orb-composer");
class BarPresentation {
  constructor({
    window,
    layout,
    area,
    cursor,
    notify,
    release = () => {},
    inputVisible = () => true,
  }) {
    this.window = window;
    this.layout = layout;
    this.area = area;
    this.cursor = cursor;
    this.notify = notify;
    this.release = release;
    this.inputVisible = inputVisible;
    this.expanded = { height: 62, settings: false, mode: "mac" };
    this.immersive = false;
    this.pinned = false;
  }
  setPinned(value) {
    this.pinned = value === true;
    if (this.pinned) this.setImmersive(false);
    return this.pinned;
  }
  autoImmerse() {
    return !this.pinned && this.setImmersive(true);
  }
  prepareInput(visibility, { call = false, voice = false, input = true } = {}) {
    // Execution avoidance is temporary; pin is an idle presentation preference,
    // never permission for our window to cover a target or consume keyboard input.
    // Camera layout stays user-controlled. Voice defaults to an orb; pinned text
    // retains its chosen expanded/collapsed state for inactive restoration.
    if (!input) return false;
    if (!call) {
      if (voice) this.setImmersive(true);
      else this.autoImmerse();
    }
    return visibility?.parkForInput() || false;
  }
  resize(height, settings, mode, callWidth, width) {
    if (this.window.isDestroyed()) return;
    // Old renderer measurements may arrive after an automatic collapse. They
    // can update the saved size, but cannot enlarge the native orb window.
    if (mode !== "orb" || settings)
      this.expanded = { height, settings, mode, callWidth, width };
    if (settings && this.immersive) this.setImmersive(false);
    this.place();
  }
  place() {
    const current = this.window.getBounds();
    const { height, settings, mode, callWidth, width } = this.expanded;
    const next = this.layout.place(
      this.area(current),
      current,
      this.immersive ? orb.height : height,
      settings,
      this.immersive ? "orb" : mode,
      callWidth,
      width,
    );
    if (Object.keys(next).some((key) => next[key] !== current[key]))
      this.window.setBounds(next);
  }
  setImmersive(value) {
    if (
      this.window.isDestroyed() ||
      (value && this.expanded.settings) ||
      this.immersive === value
    )
      return false;
    this.immersive = value;
    this.drag = null;
    this.window.setIgnoreMouseEvents(false);
    this.place();
    this.notify(value);
    if (value) {
      this.hitTest();
      this.release();
    }
    return true;
  }
  move(phase) {
    if (this.window.isDestroyed() || !this.window.isVisible()) return;
    if (phase === "start") {
      this.drag = { point: this.cursor(), bounds: this.window.getBounds() };
    } else if (phase === "end") {
      this.drag = null;
      this.hitTest();
    } else if (phase === "move" && this.drag) {
      const point = this.cursor();
      const { bounds, point: start } = this.drag;
      const area = this.area({ ...point, width: 1, height: 1 });
      // Re-read the current size: a pending resize must not undo this drag.
      const current = this.window.getBounds();
      this.window.setBounds({
        ...current,
        x: Math.round(
          Math.max(
            area.x,
            Math.min(
              bounds.x + point.x - start.x,
              area.x + area.width - current.width,
            ),
          ),
        ),
        y: Math.round(
          Math.max(
            area.y,
            Math.min(
              bounds.y + point.y - start.y,
              area.y + area.height - current.height,
            ),
          ),
        ),
      });
    }
  }
  hitTest() {
    if (!this.immersive || this.drag || this.window.isDestroyed()) return;
    const bounds = this.window.getBounds(),
      point = this.cursor();
    // Transparent corners forward mouse movement, but never consume clicks.
    const outside = !contains(
      point.x - bounds.x,
      point.y - bounds.y,
      bounds.width,
      this.inputVisible(),
    );
    this.window.setIgnoreMouseEvents(outside, { forward: true });
  }
}
module.exports = { BarPresentation };
