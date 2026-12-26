// Collapsed-panel text output. This is not a drawing, a click target, a sensor
// or a speech engine. The full answer remains in the ordinary input panel.
function shortReply(value) {
  // Preserve indices used by the speech lane (UTF-16), including newlines.
  // This is a transport bound, not a 120-character truncating subtitle.
  if (typeof value !== "string") return "";
  let text = value
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
    .slice(0, 12000);
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
  return text;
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
  show(value, options = {}) {
    this.text = shortReply(value);
    this.options = options;
    this.version++;
    clearTimeout(this.timer);
    const version = this.version;
    this.timer = setTimeout(
      () => {
        if (this.version === version) this.clear();
      },
      options.mode === "speech"
        ? 120000
        : Math.max(
            this.lifetime,
            this.text.length * 110,
            (this.text.match(/\n/g)?.length || 0) * 1200 + this.lifetime,
          ),
    );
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
    this.window.webContents.send("replyCaption", {
      ...this.options,
      id: this.options?.id ?? `reply-${this.version}`,
      text: this.text,
    });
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
    if (this.ready && this.window && !this.window.isDestroyed())
      this.window.webContents.send("replyCaption", {
        text: "",
        id: `clear-${this.version}`,
      });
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
