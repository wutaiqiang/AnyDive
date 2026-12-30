// One presentation of the shared Questions pending item. No separate answer,
// approval or task lifetime lives in this window; all answers go through main.
class DesktopQuestionWindow {
  constructor({ createWindow, area, fallback, captureVisible = () => false }) {
    Object.assign(this, { createWindow, area, fallback, captureVisible });
  }
  show(prompt) {
    this.prompt = structuredClone(prompt);
    this.answering = false;
    try {
      const area = this.area();
      const width = Math.min(460, area.width);
      const height = Math.min(330, area.height);
      const bounds = {
        x: Math.round(
          area.x + area.width - width - Math.min(24, area.width - width),
        ),
        y: Math.round(
          area.y + area.height - height - Math.min(28, area.height - height),
        ),
        width,
        height,
      };
      if (!this.window || this.window.isDestroyed()) {
        const window = (this.window = this.createWindow(bounds));
        this.ready = false;
        this.refreshCaptureProtection();
        const failed = () => {
          if (this.window !== window) return;
          const current = this.prompt;
          this.close();
          if (current) this.fallback?.(current);
        };
        window.webContents.once("did-finish-load", () => {
          if (this.window !== window || window.isDestroyed()) return;
          clearTimeout(this.loading);
          this.ready = true;
          this.publish();
        });
        window.webContents.once("did-fail-load", failed);
        window.webContents.once("render-process-gone", failed);
        window.once("closed", failed);
        this.loading = setTimeout(failed, 2500);
        this.loading.unref?.();
      }
      this.window.setBounds(bounds);
      this.publish();
      return true;
    } catch {
      this.close();
      return false;
    }
  }
  publish() {
    if (
      !this.prompt ||
      !this.ready ||
      !this.window ||
      this.window.isDestroyed()
    )
      return;
    this.window.webContents.send("desktopQuestion", this.prompt);
    this.window.showInactive(); // Opening a question must not steal app focus.
  }
  owns(event) {
    return (
      !!this.window &&
      !this.window.isDestroyed() &&
      event?.sender === this.window.webContents &&
      event?.senderFrame === this.window.webContents.mainFrame
    );
  }
  accept(event, id) {
    if (
      !this.owns(event) ||
      !this.ready ||
      !this.prompt ||
      this.prompt.id !== id ||
      this.answering
    )
      return false;
    this.answering = true;
    return true;
  }
  release(id) {
    if (this.prompt?.id !== id) return;
    this.answering = false;
    this.publish(); // An ambiguous typed answer can be corrected in-place.
  }
  refreshCaptureProtection() {
    if (this.window && !this.window.isDestroyed())
      this.window.setContentProtection(!this.captureVisible());
  }
  clear() {
    this.prompt = null;
    this.answering = false;
    if (this.window && !this.window.isDestroyed()) {
      if (this.ready) this.window.webContents.send("desktopQuestion", null);
      this.window.hide();
    }
  }
  close() {
    clearTimeout(this.loading);
    this.clear();
    const window = this.window;
    this.window = null;
    this.ready = false;
    if (window && !window.isDestroyed()) window.close();
  }
}
module.exports = { DesktopQuestionWindow };
