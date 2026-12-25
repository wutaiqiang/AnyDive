const { stroke, validScene, timeline } = require("./screen-ink");
const { artwork } = require("./ink-art");

// Display-only transactions, not desktop input. A renderer-ready ACK reveals
// the window; a separate completion ACK proves the stroke sequence finished.
class ScreenInkWindow {
  constructor({ createWindow, display, report = () => {} }) {
    Object.assign(this, { createWindow, display, report });
    this.revision = 0;
    this.sequence = 0;
    this.groupSequence = 0;
    this.strokes = [];
  }
  apply(request, token) {
    if (
      !["draw", "art", "paths", "clear", "undo", "stop"].includes(
        request?.action,
      )
    )
      throw Error("Unsupported screen annotation.");
    if (request.action === "clear") {
      this.clear();
      this.report("cleared", token);
      return;
    }
    if (request.action === "stop") {
      this.cancelPending();
      this.report("stopped", token);
      return;
    }
    const display = this.display();
    const key = JSON.stringify([
      display.id,
      display.bounds,
      display.scaleFactor,
    ]);
    const bounds = { ...display.bounds };
    let base = this.displayKey === key ? this.strokes : [];
    const interrupted = !!this.pendingGroup;
    // A new request supersedes the unfinished drawing as ONE transaction.
    // Previously finished drawings remain. Never fast-forward old strokes.
    if (this.pendingGroup)
      base = base.filter((s) => s.group !== this.pendingGroup);
    let additions = [],
      group = this.groupSequence + 1;
    if (request.action === "undo") {
      if (!interrupted)
        base = base.filter((s) => s.group !== base.at(-1)?.group);
    } else if (request.action === "draw") {
      additions = [stroke(request, this.sequence + 1, bounds)];
    } else if (request.action === "art") {
      additions = artwork(request, bounds);
    } else {
      if (
        !Array.isArray(request.strokes) ||
        !request.strokes.length ||
        request.strokes.length > 256
      )
        throw Error("Unsupported screen annotation.");
      additions = request.strokes;
    }
    // Validate before copying nested arrays or changing the existing scene.
    additions = additions.map((s, i) => ({
      shape: s?.shape,
      color: s?.color,
      width: s?.width,
      durationMs: s?.durationMs,
      ...(s?.shape === "path" ? { path: s.path } : { points: s?.points }),
      id: this.sequence + i + 1,
      group,
    }));
    const next = [...base, ...additions],
      play = additions.map((s) => s.id);
    if (
      !validScene({
        ...bounds,
        revision: this.revision + 1,
        strokes: next,
        play,
      })
    )
      throw Error("Screen annotation limit reached. Clear some marks first.");
    if (this.displayKey !== key && this.window && !this.window.isDestroyed())
      this.window.hide();
    this.displayKey = key;
    this.bounds = bounds;
    this.groupSequence = group;
    this.sequence += additions.length;
    this.strokes = next.map((s) => ({
      ...s,
      ...(s.path && { path: s.path.map((c) => [...c]) }),
      ...(s.points && { points: [...s.points] }),
    }));
    this.pendingGroup = additions.length ? group : null;
    this.play = play;
    this.revision++;
    this.token = token;
    this.acknowledged = -1;
    this.completed = -1;
    clearTimeout(this.timer);
    if (!this.strokes.length) {
      this.publish();
      if (this.window && !this.window.isDestroyed()) this.window.hide();
      this.report("cleared", token);
      return;
    }
    this.deadline(3000);
    try {
      if (!this.window || this.window.isDestroyed()) {
        const window = this.createWindow(bounds);
        this.window = window;
        this.ready = false;
        window.setIgnoreMouseEvents(true);
        window.setContentProtection(true);
        window.webContents.once("did-finish-load", () => {
          if (window !== this.window || window.isDestroyed()) return;
          this.ready = true;
          this.publish();
        });
        window.webContents.once("render-process-gone", () => this.fail(window));
        window.webContents.once("did-fail-load", () => this.fail(window));
      }
      this.window.setBounds(bounds);
      this.publish();
    } catch (error) {
      this.fail();
      throw error;
    }
  }
  fail(window = this.window) {
    if (window !== this.window) return;
    const token = this.token;
    // Do not send cleanup IPC into a dead/hung renderer. A later request
    // creates a fresh window instead of timing out against the same one.
    this.window = null;
    this.ready = false;
    this.clear();
    if (window && !window.isDestroyed()) window.destroy();
    if (token !== undefined) this.report("failed", token);
  }
  deadline(ms) {
    clearTimeout(this.timer);
    const revision = this.revision;
    this.timer = setTimeout(() => {
      if (revision !== this.revision || this.completed === revision) return;
      this.fail();
    }, ms);
    this.timer.unref?.();
  }
  publish() {
    if (!this.window || this.window.isDestroyed() || !this.ready) return;
    try {
      this.window.webContents.send("ink", {
        revision: this.revision,
        width: this.bounds.width,
        height: this.bounds.height,
        strokes: this.strokes,
        play: this.play || [],
      });
    } catch {
      this.fail();
    }
  }
  matches(event, value) {
    const window = this.window;
    return (
      window &&
      !window.isDestroyed() &&
      this.ready &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame &&
      value?.revision === this.revision &&
      value?.count === this.strokes.length &&
      value?.width === this.bounds.width &&
      value?.height === this.bounds.height
    );
  }
  accept(event, value) {
    if (
      !this.matches(event, value) ||
      this.acknowledged === this.revision ||
      !this.strokes.length
    )
      return false;
    this.acknowledged = this.revision;
    try {
      this.window.showInactive();
      this.deadline(
        (timeline(this.strokes, this.play).at(-1)?.end || 0) + 3000,
      );
      this.window.webContents.send("inkPlay", { revision: this.revision });
    } catch {
      this.fail();
      return false;
    }
    this.report("drawing", this.token);
    return true;
  }
  finish(event, value) {
    if (
      !this.matches(event, value) ||
      this.acknowledged !== this.revision ||
      this.completed === this.revision
    )
      return false;
    clearTimeout(this.timer);
    this.completed = this.revision;
    this.pendingGroup = null;
    this.play = [];
    this.report("drawn", this.token);
    return true;
  }
  cancelPending() {
    if (!this.pendingGroup) return false;
    this.strokes = this.strokes.filter((s) => s.group !== this.pendingGroup);
    this.pendingGroup = null;
    this.play = [];
    clearTimeout(this.timer);
    this.revision++;
    this.token = undefined;
    // No animated work survives this revision. Late ready/finish ACKs are inert.
    this.acknowledged = this.completed = this.revision;
    this.publish();
    if (!this.strokes.length && this.window && !this.window.isDestroyed())
      this.window.hide();
    return true;
  }
  clear() {
    clearTimeout(this.timer);
    this.revision++;
    this.strokes = [];
    this.play = [];
    this.pendingGroup = null;
    this.token = undefined;
    this.acknowledged = this.completed = this.revision;
    if (this.window && !this.window.isDestroyed()) {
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
