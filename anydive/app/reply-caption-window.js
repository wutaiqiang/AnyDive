// Collapsed-panel text output. This is not a drawing, a click target, a sensor
// or a speech engine. The full answer remains in the ordinary input panel.
function shortReply(value, { tail = false } = {}) {
  const text = String(value || "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(text);
  if (chars.length <= 120) return text;
  return tail
    ? "…" + chars.slice(-119).join("")
    : chars.slice(0, 119).join("") + "…";
}
class ReplyCaptionWindow {
  constructor({
    createWindow,
    area,
    enabled,
    captureVisible = () => false,
    lifetime = 9000,
  }) {
    Object.assign(this, {
      createWindow,
      area,
      enabled,
      captureVisible,
      lifetime,
    });
    this.text = "";
    this.version = 0;
  }
  show(value, options) {
    this.text = shortReply(value, options);
    this.version++;
    clearTimeout(this.timer);
    const version = this.version;
    this.timer = setTimeout(() => {
      if (this.version === version) this.clear();
    }, this.lifetime);
    this.timer.unref?.();
    if (!this.text || !this.enabled()) return this.hide();
    const area = this.area();
    const width = Math.min(720, Math.max(1, area.width - 48));
    const height = Math.min(120, area.height);
    const bounds = {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(Math.max(area.y, area.y + area.height - height - 28)),
      width,
      height,
    };
    if (!this.window || this.window.isDestroyed()) {
      const window = (this.window = this.createWindow(bounds));
      this.ready = false;
      window.setIgnoreMouseEvents(true);
      this.refreshCaptureProtection();
      window.webContents.once("did-finish-load", () => {
        if (window !== this.window || window.isDestroyed()) return;
        this.ready = true;
        this.publish();
      });
    }
    this.window.setBounds(bounds);
    this.publish();
  }
  publish() {
    if (
      !this.ready ||
      !this.text ||
      !this.enabled() ||
      this.window.isDestroyed()
    )
      return;
    this.window.webContents.send("replyCaption", { text: this.text });
    this.window.showInactive();
  }
  refreshCaptureProtection() {
    if (this.window && !this.window.isDestroyed())
      this.window.setContentProtection(!this.captureVisible());
  }
  hide() {
    if (this.window && !this.window.isDestroyed()) this.window.hide();
  }
  clear() {
    this.version++;
    clearTimeout(this.timer);
    this.text = "";
    this.hide();
  }
  close() {
    this.clear();
    if (this.window && !this.window.isDestroyed()) this.window.close();
    this.window = null;
    this.ready = false;
  }
}
module.exports = { ReplyCaptionWindow, shortReply };
