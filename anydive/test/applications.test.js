const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const {
  installed,
  Catalog,
  discover,
  preferredQuery,
  spotlight,
  website,
} = require("../app/applications");
const { local, validate } = require("../app/commands");
const { createText } = require("../app/documents");
const temp = async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalog-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
};
test("localized, previously unseen names work and ambiguous names fail closed", () => {
  const name = "随机" + randomUUID(),
    other = "Unseen " + randomUUID();
  installed.names = new Catalog([
    { names: [name, other, "shared"], path: "one" },
    { names: ["shared"], path: "two" },
  ]).names;
  assert.equal(installed.require(name), installed.require(other));
  assert.equal(local("打开" + name).text, name);
  assert.equal(
    local("open " + other.toUpperCase() + ".app").text,
    other.toLowerCase(),
  );
  assert.equal(local("打开" + name + "并继续"), undefined);
  assert.throws(
    () => validate([{ action: "open", text: "shared" }]),
    /Ambiguous/,
  );
  assert.equal(local("open browser"), undefined);
});
test("discovery reads desktop entry names without executing files", async (t) => {
  const root = await temp(t),
    dir = path.join(root, "applications");
  await fs.mkdir(dir);
  const name = randomUUID();
  await fs.writeFile(
    path.join(dir, "a.desktop"),
    "[Desktop Entry]\nType=Application\nName=" +
      name +
      "\nName[zh_CN]=模拟\n[Desktop Action Other]\nName=unrelated\n",
  );
  const apps = await discover(
    "linux",
    { XDG_DATA_HOME: root, XDG_DATA_DIRS: "relative" },
    root,
  );
  assert.equal(apps.require(name), apps.require("模拟"));
  assert(!apps.find("unrelated"));
});
test("common app aliases resolve across spoken languages", () => {
  installed.names = new Catalog([
    { names: ["WeChat", "微信"], path: "wechat" },
    { names: ["小红书"], path: "rednote" },
  ]).names;
  assert.equal(installed.require("weixin").path, "wechat");
  assert.equal(installed.require("wechat").path, "wechat");
  assert.equal(installed.require("微信").path, "wechat");
  assert.equal(installed.require("xhs").path, "rednote");
  assert.equal(preferredQuery("weixin"), "微信");
  assert.deepEqual(local("切换到微信", "zh-Hans", "darwin"), {
    action: "switch",
    text: "微信",
  });
  assert.deepEqual(local("switch to weixin", "en", "darwin"), {
    action: "switch",
    text: "weixin",
  });
  assert.deepEqual(local("切换到抖音", "zh-Hans", "darwin"), {
    action: "switch",
    text: "抖音",
  });
  assert.equal(local("切换到抖音", "zh-Hans", "linux"), undefined);
});
test("opening a named app prefers the local app and uses the website only when asked or absent", () => {
  installed.names = new Catalog([{ names: ["小红书"], path: "rednote" }]).names;
  assert.deepEqual(local("打开小红书", "zh-Hans", "darwin"), {
    action: "open",
    text: "小红书",
  });
  assert.deepEqual(local("打开小红书网页版", "zh-Hans", "darwin"), {
    action: "open_url",
    text: "https://www.xiaohongshu.com",
  });
  assert.equal(website("xhs"), "https://www.xiaohongshu.com");

  installed.names = new Catalog([]).names;
  assert.deepEqual(local("打开小红书", "zh-Hans", "darwin"), {
    action: "open_url",
    text: "https://www.xiaohongshu.com",
  });
  assert.deepEqual(
    validate([{ action: "open_url", text: "https://www.xiaohongshu.com" }]),
    [{ action: "open_url", text: "https://www.xiaohongshu.com" }],
  );
  assert.throws(
    () => validate([{ action: "open_url", text: "file:///tmp/x" }]),
    /Invalid URL/,
  );
});
test("switch steps reject paths and normalize app names", () => {
  assert.deepEqual(validate([{ action: "switch", text: "Weixin" }]), [
    { action: "switch", text: "weixin" },
  ]);
  for (const text of ["/tmp", "https://example.com", "a:b", ""])
    assert.throws(
      () => validate([{ action: "switch", text }]),
      /Invalid text|Unsupported app/,
      text,
    );
});
test("spotlight opens search, types the app name and confirms", async () => {
  const calls = [];
  let front = 10;
  await spotlight("weixin", {
    driver: {
      press: async (chord) => calls.push(["press", chord]),
      type: async (text) => calls.push(["type", text]),
    },
    frontmost: () => front,
    delay: async (ms) => {
      calls.push(["delay", ms]);
      front = 99;
    },
  });
  assert.deepEqual(
    calls.filter(([kind]) => kind !== "delay"),
    [
      ["press", "meta+space"],
      ["press", "meta+a"],
      ["type", "微信"],
      ["press", "enter"],
    ],
  );
});
test("spotlight does not type when search does not open", async () => {
  const calls = [];
  await assert.rejects(
    spotlight("微信", {
      driver: {
        press: async (chord) => calls.push(["press", chord]),
        type: async () => calls.push(["type"]),
      },
      frontmost: () => 10,
      delay: async () => {},
    }),
    /Spotlight/,
  );
  assert.deepEqual(calls, [["press", "meta+space"]]);
});
test("spotlight accepts an accessibility probe when frontmost does not change", async () => {
  const calls = [];
  await spotlight("微信", {
    driver: {
      press: async (chord) => calls.push(["press", chord]),
      type: async (text) => calls.push(["type", text]),
    },
    frontmost: () => 10,
    probe: () => true,
    delay: async (ms) => calls.push(["delay", ms]),
  });
  assert.deepEqual(
    calls.filter(([kind]) => kind !== "delay"),
    [
      ["press", "meta+space"],
      ["press", "meta+a"],
      ["type", "微信"],
      ["press", "enter"],
    ],
  );
});
test("documents have unique generated names and verified literal content", async (t) => {
  const dir = await temp(t),
    text = "../" + randomUUID() + "\n多行";
  const [a, b] = await Promise.all([
    createText(dir, text),
    createText(dir, "other"),
  ]);
  assert.notEqual(a, b);
  assert.equal(path.dirname(a), path.join(dir, "Documents"));
  assert.equal(await fs.readFile(a, "utf8"), text);
  if (process.platform !== "win32")
    assert.equal((await fs.stat(a)).mode & 0o077, 0);
});

test("Spotlight abort during an unfinished wait cannot type or confirm later", async () => {
  const ctrl = new AbortController(),
    pending = Promise.withResolvers(),
    calls = [];
  const run = spotlight("微信", {
    signal: ctrl.signal,
    driver: { press: (v) => calls.push(v), type: (v) => calls.push(v) },
    frontmost: () => 1,
    delay: () => pending.promise,
  });
  const stopped = assert.rejects(run, /abort/i);
  ctrl.abort();
  await stopped;
  pending.resolve();
  await Promise.resolve();
  assert.deepEqual(calls, ["meta+space"]);
});

test("Spotlight checks cancellation after native selection before it types the query", async () => {
  const ctrl = new AbortController(),
    calls = [];
  await assert.rejects(
    spotlight("微信", {
      signal: ctrl.signal,
      probe: () => true,
      delay: async () => {},
      driver: {
        press: (v) => {
          calls.push(v);
          if (v === "meta+a") ctrl.abort();
        },
        type: (v) => calls.push(v),
      },
    }),
    /abort/i,
  );
  assert.deepEqual(calls, ["meta+space", "meta+a"]);
});
