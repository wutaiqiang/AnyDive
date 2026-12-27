class Visibility {
  constructor(win, isFocused = () => win.isFocused(), onChange) {
    this.win = win;
    this.isFocused = isFocused;
    this.onChange = onChange;
    this.generation = 0;
  }
  parkForInput() {
    return this.park(undefined, { input: true });
  }
  holdSnapshot() {
    let hold = this.snapshotHold;
    if (!hold || hold.generation !== this.generation || !this.parked) {
      if (
        !this.parked &&
        (!this.park(undefined, { snapshot: true }) || !this.parked)
      )
        return null;
      hold = this.snapshotHold = { generation: this.generation, readers: 0 };
    }
    hold.readers++;
    let released = false;
    return () => {
      if (released) return false;
      released = true;
      if (--hold.readers) return false;
      if (this.snapshotHold === hold) this.snapshotHold = null;
      // A late capture must not reopen a manually hidden window or release a
      // newer input/capture's avoidance. Only the last reader restores.
      return hold.generation === this.generation && this.parked;
    };
  }
  park(point, { input = false, snapshot = false } = {}) {
    if (
      this.win.isDestroyed() ||
      !this.win.isVisible() ||
      (!input && this.isFocused())
    )
      return false;
    if (point) {
      const b = this.win.getBounds();
      if (
        point.x < b.x ||
        point.y < b.y ||
        point.x >= b.x + b.width ||
        point.y >= b.y + b.height
      )
        return false;
    }
    this.parked = true;
    this.generation++;
    this.win.hide();
    this.onChange?.("parked", {
      reason: snapshot ? "snapshot" : input ? "input" : "automatic",
    });
    return true;
  }
  restore() {
    if (!this.parked) return;
    if (
      this.snapshotHold?.generation === this.generation &&
      this.snapshotHold.readers > 0
    )
      return;
    this.parked = false;
    if (!this.win.isDestroyed() && !this.win.isVisible()) {
      this.win.showInactive();
      this.onChange?.("restored");
    }
  }
}

function watchActiveWindow(win, onActive, intervalMs = 200) {
  const timer = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    if (!win.isFocused()) onActive();
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

module.exports = { Visibility, watchActiveWindow };
