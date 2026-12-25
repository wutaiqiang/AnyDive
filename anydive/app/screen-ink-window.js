const { stroke, validScene } = require("./screen-ink");

// A persistent, display-only layer, separate from transient preselect marks,
// subtitles and decorative artwork. No input injection or model transport.
class ScreenInkWindow {
  constructor({ createWindow, display, report = () => {} }) {
    this.createWindow = createWindow;
    this.display = display;
    this.report = report;
    this.revision = 0;
    this.sequence = 0;
    this.strokes = [];
  }
  apply(request, token) {
    if (!["draw", "clear", "undo"].includes(request?.action))
      throw Error("Unsupported screen annotation.");
    if (request.action === "clear") {
      this.clear();
      this.report("cleared", token);
      return;
    }
    const display = this.display();
    const key = JSON.stringify([
      display.id,
      display.bounds,
      display.scaleFactor,
    ]);
    // Screen changes invalidate placement rather than moving old circles to
    // unrelated content on another display.
    if (this.displayKey !== key) this.clear();
    this.displayKey = key;
    this.bounds = { ...display.bounds };
    const next =
      request.action === "undo"
        ? this.strokes.slice(0, -1)
        : [...this.strokes, stroke(request, ++this.sequence, this.bounds)];
    if (
      !validScene({
        ...this.bounds,
        revision: this.revision + 1,
        strokes: next,
      })
    )
      throw Error("Screen annotation limit reached. Clear some marks first.");
    this.strokes = next;
    this.revision++;
    this.token = token;
    clearTimeout(this.timer);
    const revision = this.revision;
    this.timer = setTimeout(() => {
      if (revision !== this.revision || this.acknowledged === revision) return;
      this.clear();
      this.report("failed", token);
    }, 3000);
    this.timer.unref?.();
    this.acknowledged = -1;
    if (!next.length) {
      clearTimeout(this.timer);
      this.acknowledged = this.revision;
      this.publish();
      if (this.window && !this.window.isDestroyed()) this.window.hide();
      this.report("cleared", token);
      return;
    }
    if (!this.window || this.window.isDestroyed()) {
      const window = this.createWindow(this.bounds);
      this.window = window;
      this.ready = false;
      window.setIgnoreMouseEvents(true);
      window.setContentProtection(true);
      window.webContents.once("did-finish-load", () => {
        if (window !== this.window || window.isDestroyed()) return;
        this.ready = true;
        this.publish();
      });
      const failed = () => {
        if (window !== this.window) return;
        const token = this.token;
        this.ready = false;
        this.clear();
        this.window = null;
        if (!window.isDestroyed()) window.destroy();
        if (token !== undefined) this.report("failed", token);
      };
      window.webContents.once("render-process-gone", failed);
      window.webContents.once("did-fail-load", failed);
    }
    this.window.setBounds(this.bounds);
    this.publish();
  }
  publish() {
    if (!this.window || this.window.isDestroyed() || !this.ready) return;
    this.window.webContents.send("ink", {
      revision: this.revision,
      width: this.bounds.width,
      height: this.bounds.height,
      strokes: this.strokes,
    });
  }
  accept(event, value) {
    const window = this.window;
    if (
      !window ||
      window.isDestroyed() ||
      !this.ready ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      value?.revision !== this.revision ||
      value?.count !== this.strokes.length ||
      value?.width !== this.bounds.width ||
      value?.height !== this.bounds.height ||
      this.acknowledged === this.revision
    )
      return false;
    clearTimeout(this.timer);
    this.acknowledged = this.revision;
    if (this.strokes.length) {
      window.showInactive();
      this.report("drawn", this.token);
    }
    return true;
  }
  clear() {
    clearTimeout(this.timer);
    this.revision++;
    this.strokes = [];
    this.token = undefined;
    if (this.window && !this.window.isDestroyed()) {
      // Hide synchronously; no old renderer acknowledgement can show it again.
      this.window.hide();
      this.publish();
    }
  }
  close() {
    this.clear();
    const window = this.window;
    this.window = null;
    if (window && !window.isDestroyed()) window.destroy();
  }
}
module.exports = { ScreenInkWindow };
