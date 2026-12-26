const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { AppPresence, trayImage } = require("../app/app-presence");

const assets = path.join(__dirname, "../assets");
function fixture({
  platform = "darwin",
  missing = false,
  trayFails = false,
  dockFails = false,
} = {}) {
  const calls = [],
    reports = [];
  let visible = false,
    created = 0;
  const picture = () => ({
    isEmpty: () => false,
    resize(size) {
      calls.push(["resize", size]);
      return this;
    },
    setTemplateImage(value) {
      calls.push(["template", value]);
    },
  });
  const nativeImage = {
    createFromPath(file) {
      calls.push(["image", file]);
      return missing ? { isEmpty: () => true } : picture();
    },
    createFromDataURL(url) {
      calls.push(["fallback"]);
      // The embedded fallback is the actual opaque-logo/transparent-background
      // PNG, not an empty buffer that mocks would accidentally accept.
      assert.deepEqual(
        Buffer.from(url.split(",")[1], "base64"),
        fs.readFileSync(path.join(assets, "trayTemplate@2x.png")),
      );
      return picture();
    },
  };
  const app = {
    dock: {
      setIcon() {
        calls.push(["dock-icon"]);
      },
      isVisible: () => visible,
      async show() {
        calls.push(["dock-show"]);
        if (dockFails) throw Error("Unavailable");
        visible = true;
      },
    },
  };
  class Tray {
    constructor(image) {
      created++;
      if (trayFails) throw Error("Tray unavailable");
      this.image = image;
    }
    setToolTip(title) {
      calls.push(["tooltip", title]);
    }
    isDestroyed() {
      return !!this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
  }
  const presence = new AppPresence({
    app,
    Tray,
    nativeImage,
    assets,
    platform,
    report: (value) => reports.push(value),
  });
  return {
    presence,
    calls,
    reports,
    get created() {
      return created;
    },
    app,
    nativeImage,
  };
}

test("macOS status item uses a monochrome template, keeps one strong reference and restores Dock independently", async () => {
  const f = fixture();
  const tray = f.presence.start("AnyDive");
  assert.equal(f.presence.start("AnyDive"), tray);
  await f.presence.restoreDock();
  assert.equal(f.created, 1);
  assert(
    f.calls.some(
      ([kind, file]) => kind === "image" && file.endsWith("trayTemplate.png"),
    ),
  );
  assert(
    f.calls.some(([kind, value]) => kind === "template" && value === true),
  );
  assert.deepEqual(
    f.calls.filter(([kind]) => kind === "dock-show"),
    [["dock-show"]],
  );
  assert.deepEqual(
    f.reports.map((r) => [r.presenceComponent, r.state]),
    [
      ["tray", "ready"],
      ["dock", "ready"],
    ],
  );
  f.presence.dispose();
  assert(tray.isDestroyed());
});

test("missing tray assets fall back to the embedded logo while retaining the bundle Dock icon", async () => {
  const f = fixture({ missing: true });
  assert(f.presence.start("AnyDive"));
  await f.presence.restoreDock();
  assert(f.calls.some(([kind]) => kind === "fallback"));
  assert(
    f.reports.some(
      (r) => r.presenceComponent === "tray-image" && r.state === "fallback",
    ),
  );
  assert(!f.calls.some(([kind]) => kind === "dock-icon"));
  assert.equal(f.app.dock.isVisible(), true);
});

test("failed status item does not suppress Dock; failed Dock does not suppress status item", async () => {
  const a = fixture({ trayFails: true });
  assert.equal(a.presence.start("AnyDive"), undefined);
  await a.presence.restoreDock();
  assert.equal(a.app.dock.isVisible(), true);
  const b = fixture({ dockFails: true });
  assert(b.presence.start("AnyDive"));
  await b.presence.restoreDock();
  assert(
    b.reports.some(
      (r) => r.presenceComponent === "dock" && r.state === "failed",
    ),
  );
});

test("restore does not focus a panel, re-show an already visible Dock or revive during exit", async () => {
  const f = fixture();
  f.presence.start("AnyDive");
  const first = f.presence.restoreDock();
  assert.equal(first, f.presence.restoreDock());
  await first;
  await f.presence.restoreDock();
  assert.equal(f.calls.filter(([kind]) => kind === "dock-show").length, 1);
  const g = fixture();
  const tray = g.presence.start("AnyDive");
  g.presence.dispose();
  await g.presence.restoreDock();
  await new Promise(setImmediate);
  assert.equal(
    g.calls.some(([kind]) => kind === "dock-show"),
    false,
  );
  assert(tray.isDestroyed());
});

test("Windows/Linux keep the colored icon and never access macOS Dock", async () => {
  for (const platform of ["win32", "linux"]) {
    const f = fixture({ platform });
    delete f.app.dock;
    assert(f.presence.start("AnyDive"));
    await f.presence.restoreDock();
    assert(
      !f.calls.some(([kind]) => kind.startsWith("dock") || kind === "template"),
    );
    assert(
      f.calls.some(
        ([kind, file]) => kind === "image" && file.endsWith("tray.png"),
      ),
    );
  }
});

test("malformed images cannot be passed to Tray as an invisible icon", () => {
  assert.throws(
    () =>
      trayImage(
        {
          createFromPath: () => {
            throw Error("Bad asset");
          },
          createFromDataURL: () => ({ isEmpty: () => true }),
        },
        assets,
        "darwin",
      ),
    /unavailable/,
  );
});

test("both template scales are packaged and shell entry is created before credential migration", () => {
  for (const [name, size] of [
    ["trayTemplate.png", 18],
    ["trayTemplate@2x.png", 36],
  ]) {
    const bytes = fs.readFileSync(path.join(assets, name));
    assert.equal(bytes.subarray(1, 4).toString(), "PNG");
    assert.equal(bytes.readUInt32BE(16), size);
    assert.equal(bytes.readUInt32BE(20), size);
  }
  const main = fs.readFileSync(path.join(__dirname, "../app/main.js"), "utf8");
  assert(
    main.indexOf("tray = appPresence.start(appTitle)") <
      main.indexOf("const migrated = accounts.migrate"),
  );
  assert.equal((main.match(/tray = appPresence\.start\(/g) || []).length, 1);
  assert(!main.includes("new Tray("));
});
