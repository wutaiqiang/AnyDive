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
    if (this.questionPresentation) return false;
    return !this.pinned && this.setImmersive(true);
  }
  showQuestion() {
    if (this.window.isDestroyed()) return;
    this.questionPresentation ??= { resume: this.immersive };
    // A prompt is a temporary presentation, not a user expand gesture. Never
    // focus the app, restart a call or change the remembered idle footprint.
    this.setImmersive(false, true);
    this.hitTest();
  }
  hideQuestion() {
    const previous = this.questionPresentation;
    this.questionPresentation = null;
    if (!previous || this.window.isDestroyed()) return;
    this.setImmersive(previous.resume, true);
    this.hitTest();
  }
  prepareInput(visibility, { call = false, voice = false, input = true } = {}) {
    if (!input || this.window.isDestroyed()) return false;
    // Pin remembers the IDLE footprint, not permission to cover a click target.
    // Keep an orb visible during execution instead of hiding our only entry
    // until a possibly slow model turn completes. Native input passes through
    // the entire orb; after native cleanup it becomes interactive again.
    if (this.expanded.settings) return visibility?.parkForInput() || false;
    this.avoidance ??= {
      resume: call || (!voice && this.pinned) ? this.immersive : true,
      active: false,
    };
    const changed = !this.avoidance.active || !this.immersive;
    this.avoidance.active = true;
    this.setImmersive(true, true);
    this.release();
    this.hitTest();
    this.showParked(visibility);
    return changed;
  }
  showParked(visibility) {
    // Never reopen a manually hidden/closed window. Only undo our temporary
    // avoidance; showing inactive must not steal focus from the target app.
    if (
      visibility?.parked &&
      !visibility.snapshotHold?.readers &&
      !this.window.isDestroyed()
    ) {
      visibility.parked = false;
      if (!this.window.isVisible()) this.window.showInactive();
    }
  }
  completeInput(visibility, { releasePending = false } = {}) {
    if (!this.avoidance || this.window.isDestroyed()) return;
    this.avoidance.active = releasePending;
    this.showParked(visibility);
    this.hitTest();
  }
  finishInput() {
    const previous = this.avoidance;
    this.avoidance = null;
    if (!previous || this.window.isDestroyed()) return;
    this.setImmersive(previous.resume, true);
    if (this.immersive) this.hitTest();
    else this.window.setIgnoreMouseEvents(false);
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
  setImmersive(value, temporary = false) {
    if (this.questionPresentation && temporary && value) return false;
    if (this.questionPresentation && !temporary)
      this.questionPresentation.resume = value;
    // An explicit expand/collapse wins over the earlier automatic preference.
    if (this.avoidance && !temporary) this.avoidance.resume = value;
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
    this.hitTest();
    if (value) {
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
    if (this.drag || this.window.isDestroyed()) return;
    if (this.questionPresentation) {
      this.window.setIgnoreMouseEvents(false);
      return;
    }
    if (this.avoidance?.active) {
      this.window.setIgnoreMouseEvents(true, { forward: true });
      return;
    }
    if (!this.immersive) {
      this.window.setIgnoreMouseEvents(false);
      return;
    }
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
