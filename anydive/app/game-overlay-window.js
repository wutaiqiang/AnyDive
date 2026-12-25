class GameOverlayWindow {
  constructor({
    createWindow,
    onSelect,
    onFailure,
    label,
    captureVisible = () => false,
  }) {
    Object.assign(this, {
      createWindow,
      onSelect,
      onFailure,
      label,
      captureVisible,
    });
  }
  refreshCaptureProtection() {
    if (this.window && !this.window.isDestroyed())
      this.window.setContentProtection(!this.captureVisible());
  }
  choose(target, epoch) {
    this.close();
    this.target = target;
    this.epoch = epoch;
    this.selecting = true;
    this.scene = { selecting: true, epoch, label: this.label };
    const { x, y, width, height } = target;
    const window = (this.window = this.createWindow({ x, y, width, height }));
    window.setContentProtection(!this.captureVisible());
    window.webContents.once("did-finish-load", () => {
      if (window !== this.window || window.isDestroyed()) return;
      this.ready = true;
      this.publish();
      window.show();
    });
    const failed = () => {
      if (window === this.window) {
        this.close();
        this.onFailure();
      }
    };
    window.webContents.once("render-process-gone", failed);
    window.webContents.once("did-fail-load", failed);
    window.on("closed", () => {
      if (window === this.window) {
        this.window = null;
        this.onFailure();
      }
    });
  }
  accept(event, value) {
    const win = this.window;
    if (
      !win ||
      win.isDestroyed() ||
      !this.selecting ||
      !this.ready ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      value?.epoch !== this.epoch ||
      value.width !== this.target.width ||
      value.height !== this.target.height
    )
      return false;
    const r = value.region;
    if (
      !r ||
      ![r.x, r.y, r.width, r.height].every(Number.isFinite) ||
      r.width < 40 ||
      r.height < 40 ||
      r.x < 0 ||
      r.y < 0 ||
      r.x + r.width > this.target.width ||
      r.y + r.height > this.target.height
    )
      return false;
    this.selecting = false;
    win.setIgnoreMouseEvents(true);
    win.setFocusable(false);
    win.showInactive();
    this.onSelect(
      {
        x: this.target.x + r.x,
        y: this.target.y + r.y,
        width: r.width,
        height: r.height,
      },
      this.epoch,
    );
    return true;
  }
  update(scene) {
    if (!scene) return this.close();
    if (!this.window || this.window.isDestroyed() || this.selecting) return;
    this.scene = {
      ...scene,
      selecting: false,
      origin: { x: this.target.x, y: this.target.y },
    };
    this.publish();
  }
  publish() {
    if (this.ready && this.window && !this.window.isDestroyed())
      this.window.webContents.send("gameScene", this.scene);
  }
  close() {
    const win = this.window;
    this.window = null;
    this.ready = false;
    this.selecting = false;
    if (win && !win.isDestroyed()) win.destroy();
  }
}
module.exports = { GameOverlayWindow };
