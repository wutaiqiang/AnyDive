const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  browserFor,
  appleScript,
  normalizeUrl,
  readActiveTab,
} = require("../app/browser-tabs");

test("browser detection maps active apps and bundle paths", () => {
  assert.equal(browserFor("", "/Applications/Google Chrome.app").key, "chrome");
  assert.equal(browserFor("Microsoft Edge").key, "edge");
  assert.equal(browserFor("", "/Applications/Safari.app").key, "safari");
  assert.equal(browserFor("Notes"), null);
});

test("active-tab AppleScript is scoped to Chromium and Safari tabs", () => {
  const chrome = appleScript(browserFor("Google Chrome"));
  assert.match(chrome, /com\.google\.Chrome/);
  assert.match(chrome, /active tab of front window/);
  const safari = appleScript(browserFor("Safari"));
  assert.match(safari, /com\.apple\.Safari/);
  assert.match(safari, /current tab of front window/);
});

test("readActiveTab parses Chrome output and drops fragments", async () => {
  const calls = [];
  const tab = await readActiveTab({
    bundlePath: "/Applications/Google Chrome.app",
    exec: async (command, args, options) => {
      calls.push([command, args, options]);
      return {
        stdout:
          "https://example.com/article?id=2#comments\nExample — Article Title\n",
      };
    },
  });
  assert.equal(calls[0][0], "/usr/bin/osascript");
  assert.equal(tab.browser, "chrome");
  assert.equal(tab.url, "https://example.com/article?id=2");
  assert.equal(tab.title, "Example — Article Title");
});

test("readActiveTab ignores unsupported apps, local URLs and AppleScript failures", async () => {
  assert.equal(
    await readActiveTab({
      app: "Notes",
      exec: async () => {
        throw Error("should not run");
      },
    }),
    null,
  );
  assert.equal(
    await readActiveTab({
      app: "Safari",
      exec: async () => ({ stdout: "file:///Users/me/page.html\nLocal\n" }),
    }),
    null,
  );
  assert.equal(
    await readActiveTab({
      app: "Safari",
      exec: async () => {
        throw Error("automation denied");
      },
    }),
    null,
  );
  assert.equal(normalizeUrl("javascript:alert(1)"), "");
  assert.equal(
    normalizeUrl("https://example.com/a#b"),
    "https://example.com/a",
  );
});

test("foreground address reads preserve fragments and reject embedded credentials", async () => {
  const tab = await readActiveTab({
    app: "Safari",
    preserveFragment: true,
    exec: async () => ({
      stdout: "https://example.com/page?a=1#comments\nTitle",
    }),
  });
  assert.equal(tab.url, "https://example.com/page?a=1#comments");
  assert.equal(normalizeUrl("https://user:secret@example.com"), "");
  assert.equal(normalizeUrl("https://example.com/pa\0ge"), "");
});

test("Canary tab reads target Canary rather than stable Chrome", async () => {
  let script;
  await readActiveTab({
    bundlePath: "/Applications/Google Chrome Canary.app",
    exec: async (_command, args) => {
      script = args[1];
      return { stdout: "https://example.com\nTitle" };
    },
  });
  assert.match(script, /com\.google\.Chrome\.canary/);
});
