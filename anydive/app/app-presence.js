const path = require("node:path");

// Last-resort transparent monochrome logo. Missing packaged assets must not
// leave a running assistant with an invisible tray and no recovery entry.
const fallback =
  "iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAB20lEQVR4nO3U4W3aQACG4e8mqDtBrxs4G7gThA3iThB3grgTFCYomSBkgpAJ4m6AJ6jZoO/pFOGC7w6oXfGDV3qkSKeYL46N0YV1HZTqOijV/xiU4w6F/M/Rz4we/kMZblFLstq1QIVgBmOW4R4VMvR7RKlEBmPkPjw0xPUNcyQbY5B7PmpJVoe1mKHBURmcW44fKDTcM0pJHY7unEEZHlBhqBbubIWTMzilQtJPWA23QK0T70o/g2PK8IAKQ73CnTVwWfnXvpT/17o63GCjSAaprKQn5NivRSlpLZ+VH15quK9YKpJBrEJ+TIZ+LWrtLu7O3ZAKobaw8ncqmEGoQtIL+r1iKe+9HG60VbwbNIhmEOo3MmyxwhwN+pXyD3ks9/ul/DWSxQYV8re3wVCl0mN+oVT4GgfFBsWykt6QIdQCtfwfdXQG5zTHPYZ6RK3E6x3K4Jxq+bfqvRYrzLHRrjvMkGEjP3atSAbnZuU16NAvwwty7LeU/z4azGCK3JhC4b6j1kAGY+fuyhtidfiIg6YYVOvv5yvUF6y1l8HY1bqwQTM8IdVnbLSXwRRtJH1CqGe44QdNNSjHWtIH7NfCnXc4yGCqrPwX5S1cW6xQocNgBhfVdVCq66BUfwByqlklNo5SbQAAAABJRU5ErkJggg==";

function trayImage(nativeImage, assets, platform, report = () => {}) {
  let image;
  try {
    image = nativeImage.createFromPath(
      path.join(
        assets,
        platform === "darwin" ? "trayTemplate.png" : "tray.png",
      ),
    );
    if (image.isEmpty()) image = null;
  } catch {}
  if (!image) {
    report({ presenceComponent: "tray-image", state: "fallback" });
    image = nativeImage.createFromDataURL("data:image/png;base64," + fallback);
  }
  if (image.isEmpty()) throw Error("Tray image unavailable");
  image = image.resize({ width: 18, height: 18 });
  if (platform === "darwin") image.setTemplateImage(true);
  return image;
}

class AppPresence {
  constructor({ app, Tray, nativeImage, assets, platform, report = () => {} }) {
    Object.assign(this, { app, Tray, nativeImage, assets, platform, report });
  }
  start(title) {
    if (this.started) return this.tray;
    this.started = true;
    // Dock and status item are independent: a failed asset or status item
    // must not prevent the other recovery entry from being created.
    if (this.platform === "darwin") {
      try {
        const icon = this.nativeImage.createFromPath(
          path.join(this.assets, "icon.png"),
        );
        if (!icon.isEmpty()) this.app.dock?.setIcon(icon);
        else this.report({ presenceComponent: "dock-image", state: "missing" });
      } catch {
        this.report({ presenceComponent: "dock-image", state: "failed" });
      }
      void this.restoreDock();
    }
    try {
      this.tray = new this.Tray(
        trayImage(this.nativeImage, this.assets, this.platform, this.report),
      );
      this.tray.setToolTip(title);
      this.report({ presenceComponent: "tray", state: "ready" });
    } catch {
      this.report({ presenceComponent: "tray", state: "failed" });
    }
    return this.tray;
  }
  restoreDock() {
    if (this.platform !== "darwin" || !this.app.dock || this.disposed)
      return Promise.resolve();
    if (this.restoring) return this.restoring;
    this.restoring = Promise.resolve()
      .then(async () => {
        // Do not activate/focus any window, and do not change user panel state.
        if (this.disposed) return;
        try {
          if (!this.app.dock.isVisible()) await this.app.dock.show();
          if (!this.disposed)
            this.report({
              presenceComponent: "dock",
              state: this.app.dock.isVisible() ? "ready" : "unavailable",
            });
        } catch {
          if (!this.disposed)
            this.report({ presenceComponent: "dock", state: "failed" });
        }
      })
      .finally(() => {
        this.restoring = null;
      });
    return this.restoring;
  }
  dispose() {
    this.disposed = true;
    if (this.tray && !this.tray.isDestroyed()) this.tray.destroy();
    this.tray = null;
  }
}

module.exports = { AppPresence, trayImage };
