const test = require("node:test");
const assert = require("node:assert/strict");
const {
  context,
  findRunningApp,
  preferredBrowser,
  openWebsite,
} = require("../app/running-apps");

const chrome = {
  pid: 12001,
  name: "Google Chrome",
  bundlePath: "/Applications/Google Chrome.app",
};
const safari = {
  pid: 12002,
  name: "Safari",
  bundlePath: "/Applications/Safari.app",
};
const chat = {
  pid: 12003,
  name: "微信",
  bundlePath: "/Applications/WeChat.app",
};

test("running application lookup uses exact observed names and aliases, never guesses a partial name", () => {
  assert.deepEqual(findRunningApp("Chrome", [chat, chrome]), chrome);
  assert.deepEqual(findRunningApp("微信", [{ ...chat, name: "WeChat" }]), {
    ...chat,
    name: "WeChat",
  });
  assert.equal(
    findRunningApp("京", [
      { ...chat, name: "京 ME", bundlePath: "/Applications/JingME.app" },
    ]),
    undefined,
  );
  const second = { ...chrome, pid: 12005 };
  assert.equal(findRunningApp("Chrome", [chrome, second]), null);
  assert.deepEqual(
    findRunningApp("Chrome", [chrome, second], second.pid),
    second,
  );
});

test("running browser preference follows foreground, then previous, not Safari", () => {
  const rows = [safari, chrome, chat];
  assert.deepEqual(preferredBrowser(rows, chrome.pid), chrome);
  assert.deepEqual(preferredBrowser(rows, chat.pid, chrome.pid), chrome);
  assert.deepEqual(preferredBrowser([chrome, chat], chat.pid), chrome);
  assert.equal(preferredBrowser([chat], chat.pid), null);
  const snapshot = context(rows, chat.pid, chrome.pid);
  assert.deepEqual(snapshot.preferredBrowser, {
    name: chrome.name,
    pid: chrome.pid,
  });
  assert.equal(snapshot.applications.length, 3);
  assert(
    !JSON.stringify(snapshot).includes("/Applications/"),
    "planner does not need bundle paths",
  );
  assert.match(snapshot.policy, /Unless the user names a browser/);
});

test("browser inventory rejects duplicate, invalid and non-browser entries", () => {
  assert.equal(
    preferredBrowser([
      chat,
      {
        ...chrome,
        name: "Ledger Live",
        bundlePath: "/Applications/Ledger Live.app",
      },
    ]),
    null,
  );
  assert.equal(
    context([
      chrome,
      chrome,
      { ...safari, pid: 0 },
      { ...chat, name: "\nSafari" },
    ]).applications.length,
    1,
  );
});

test("website handoff reuses the live browser without requesting another instance", async () => {
  const calls = [];
  const driver = {
    runningApplications: () => [safari, chrome, chat],
    active: () => chat.pid,
    bundlePath: (pid) => (pid === chrome.pid ? chrome.bundlePath : ""),
  };
  await openWebsite("https://example.test/news", {
    driver,
    previousPid: chrome.pid,
    openExternal: () => assert.fail("must not open the system-default Safari"),
    exec: async (...args) => calls.push(args),
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 2), [
    "/usr/bin/open",
    ["-a", chrome.bundlePath, "https://example.test/news"],
  ]);
  assert(!calls[0][1].includes("-n"));
});

test("no running browser uses the system default, not a hardcoded application", async () => {
  const calls = [];
  await openWebsite("https://example.test/", {
    driver: { runningApplications: () => [chat], active: () => chat.pid },
    openExternal: async (url) => calls.push(url),
    exec: () => assert.fail("must not launch Safari explicitly"),
  });
  assert.deepEqual(calls, ["https://example.test/"]);
});

test("a stale PID is not activated and failed handoffs never open another browser", async () => {
  const calls = [];
  await openWebsite("https://example.test/", {
    driver: {
      runningApplications: () => [chrome],
      bundlePath: () => chat.bundlePath,
    },
    openExternal: async (url) => calls.push(url),
    exec: () => assert.fail("stale browser process"),
  });
  assert.equal(calls.length, 1);
  await assert.rejects(
    openWebsite("https://example.test/", {
      driver: {
        runningApplications: () => [chrome],
        bundlePath: () => chrome.bundlePath,
      },
      openExternal: () =>
        assert.fail("unknown dispatch cannot be retried in another browser"),
      exec: async () => {
        throw Error("handoff timed out");
      },
    }),
    /timed out/,
  );
});

test("owner interruption prevents any browser handoff", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    openWebsite("https://example.test/", {
      driver: {},
      signal: controller.signal,
      openExternal: () => assert.fail("interrupted"),
    }),
    { name: "AbortError" },
  );
});
