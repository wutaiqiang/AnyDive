// Local display only: no camera acquisition, model request or desktop authority.
// One frame in flight + one latest replacement keeps a slow renderer bounded.
const MAX_FRAME = 900000;
const number = (value, fallback) => (Number.isFinite(value) ? value : fallback);
function fit(bounds, area) {
  const width = Math.min(
    area.width,
    Math.max(220, Math.round(number(bounds?.width, 360))),
  );
  const height = Math.min(
    area.height,
    Math.max(160, Math.round(number(bounds?.height, 250))),
  );
  return {
    width,
    height,
    x: Math.max(
      area.x,
      Math.min(
        area.x + area.width - width,
        Math.round(number(bounds?.x, area.x + area.width - width - 24)),
      ),
    ),
    y: Math.max(
      area.y,
      Math.min(
        area.y + area.height - height,
        Math.round(number(bounds?.y, area.y + 24)),
      ),
    ),
  };
}
class CameraPip {
  constructor({
    createWindow,
    workArea,
    allowed,
    changed = () => {},
    clock = () => performance.now(),
    captureVisible = () => false,
    mirrored = () => false,
  }) {
    Object.assign(this, {
      createWindow,
      workArea,
      allowed,
      changed,
      clock,
      captureVisible,
      mirrored,
    });
    this.epoch = 0;
  }
  snapshot() {
    return {
      open: !!this.window,
      epoch: this.epoch,
      passThrough: !!this.passThrough,
    };
  }
  open() {
    if (!this.allowed())
      throw Error(
        "Turn on the call camera before opening its floating window.",
      );
    if (this.window) return this.snapshot();
    this.epoch++;
    this.sequence = -1;
    this.lastAt = -Infinity;
    this.passThrough = false;
    const win = (this.window = this.createWindow(
      fit(this.bounds, this.workArea(this.bounds)),
    ));
    win.setFocusable(false);
    win.setIgnoreMouseEvents(!!this.executing, { forward: true });
    this.refreshCaptureProtection();
    this.loadTimer = setTimeout(() => {
      if (this.window === win && !this.ready) this.close();
    }, 5000);
    this.loadTimer.unref?.();
    win.webContents.once("did-finish-load", () => {
      if (this.window !== win) return;
      if (!this.allowed()) return this.close();
      clearTimeout(this.loadTimer);
      this.ready = true;
      win.showInactive();
      this.flush();
    });
    const failed = () => {
      if (this.window === win) this.close();
    };
    win.webContents.once("did-fail-load", failed);
    win.webContents.once("render-process-gone", failed);
    win.on("closed", failed);
    win.on("move", () => {
      if (this.window === win) this.bounds = win.getBounds();
    });
    win.on("resize", () => {
      if (this.window === win) this.bounds = win.getBounds();
    });
    this.changed(this.snapshot());
    return this.snapshot();
  }
  owns(event) {
    return (
      !!this.window &&
      !this.window.isDestroyed() &&
      event?.sender === this.window.webContents &&
      event?.senderFrame === this.window.webContents.mainFrame
    );
  }
  offer(value) {
    if (!this.allowed()) {
      this.close();
      return false;
    }
    if (
      !this.window ||
      value?.epoch !== this.epoch ||
      !Number.isSafeInteger(value.sequence) ||
      value.sequence <= this.sequence ||
      typeof value.image !== "string" ||
      value.image.length > MAX_FRAME ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value.image) ||
      this.clock() - this.lastAt < 65
    )
      return false;
    this.sequence = value.sequence;
    this.lastAt = this.clock();
    this.pending = {
      epoch: this.epoch,
      sequence: value.sequence,
      image: value.image,
      mirrored: this.mirrored(),
    };
    this.flush();
    return true;
  }
  flush() {
    if (!this.ready || !this.window || this.inflight || !this.pending) return;
    if (!this.allowed()) return this.close();
    const frame = (this.inflight = this.pending);
    this.pending = null;
    try {
      this.window.webContents.send("cameraPipFrame", frame);
    } catch {
      this.close();
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.inflight === frame) this.close();
    }, 2500);
    this.timer.unref?.();
  }
  acknowledge(event, value) {
    if (
      !this.owns(event) ||
      !this.inflight ||
      value?.epoch !== this.epoch ||
      value.sequence !== this.inflight.sequence
    )
      return false;
    clearTimeout(this.timer);
    this.inflight = null;
    this.flush();
    return true;
  }
  through(on) {
    if (!this.window || typeof on !== "boolean") return this.snapshot();
    this.passThrough = on;
    this.window.setIgnoreMouseEvents(on || !!this.executing, { forward: true });
    this.changed(this.snapshot());
    return this.snapshot();
  }
  setExecuting(on) {
    this.executing = on === true;
    if (this.window && !this.window.isDestroyed())
      this.window.setIgnoreMouseEvents(this.executing || !!this.passThrough, {
        forward: true,
      });
  }
  hint(value) {
    if (this.window && this.ready)
      this.window.webContents.send("cameraPipHint", value);
  }
  refreshCaptureProtection() {
    if (this.window && !this.window.isDestroyed())
      this.window.setContentProtection(!this.captureVisible());
  }
  refit() {
    if (this.window && !this.window.isDestroyed())
      this.window.setBounds(
        fit(this.window.getBounds(), this.workArea(this.window.getBounds())),
      );
  }
  close() {
    const win = this.window;
    if (!win) return this.snapshot();
    this.window = null;
    this.epoch++;
    this.ready = false;
    this.inflight = this.pending = null;
    this.passThrough = false;
    clearTimeout(this.timer);
    clearTimeout(this.loadTimer);
    if (!win.isDestroyed()) {
      this.bounds = win.getBounds();
      win.destroy();
    }
    this.changed(this.snapshot());
    return this.snapshot();
  }
}
module.exports = { CameraPip, fit };
