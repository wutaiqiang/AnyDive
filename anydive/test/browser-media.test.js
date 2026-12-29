const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { operateMedia } = require("../app/browser-media");
const { BrowserReference, scriptFor } = require("../app/browser-reference");
function player(overrides = {}) {
  return {
    paused: false,
    ended: false,
    seeking: false,
    currentTime: 10,
    volume: 0.8,
    seekable: { length: 1, start: () => 0, end: () => 100 },
    getBoundingClientRect: () => ({
      width: 100,
      height: 100,
      left: 0,
      right: 100,
      top: 0,
      bottom: 100,
    }),
    getAttribute: () => null,
    pause() {
      this.paused = true;
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    },
    ...overrides,
  };
}
function operation(players, action, value) {
  return JSON.parse(
    vm.runInNewContext(
      `(${operateMedia.toString()})(${JSON.stringify(action)},${JSON.stringify(value)})`,
      {
        document: { querySelectorAll: () => players },
        location: { protocol: "https:" },
        innerWidth: 1000,
        innerHeight: 1000,
        getComputedStyle: () => ({
          display: "block",
          visibility: "visible",
          opacity: "1",
        }),
      },
    ),
  );
}
test("absolute player operations read back the actual property without toggling", () => {
  const video = player();
  for (let i = 0; i < 2; i++)
    assert.equal(operation([video], "media_pause", null).status, "verified");
  assert.equal(video.paused, true);
  assert.equal(operation([video], "media_play", null).state.paused, false);
  assert.equal(operation([video], "media_seek", 42).state.currentTime, 42);
  assert.equal(operation([video], "media_volume", 0.25).state.volume, 0.25);
  assert.equal(operation([video], "media_seek", 101).status, "not-dispatched");
  assert.equal(operation([video], "media_volume", 2).status, "not-dispatched");
});
test("ambiguous, hidden and unsupported players are not guessed; pending seek is not success", () => {
  assert.equal(operation([], "media_pause", null).status, "not-dispatched");
  assert.equal(
    operation([player(), player()], "media_pause", null).status,
    "not-dispatched",
  );
  assert.equal(
    operation([player({ hidden: true })], "media_pause", null).status,
    "not-dispatched",
  );
  assert.equal(
    operation([player({ seeking: true })], "media_seek", 30).status,
    "dispatched",
  );
  assert.equal(
    operation([player()], "eval", "alert(1)").status,
    "not-dispatched",
  );
});
function fixture() {
  let epoch = 1,
    now = 100,
    dispatched = 0;
  const calls = [];
  const page = JSON.stringify({
    version: 1,
    url: "https://example.test/watch?secret=private",
    title: "Watch",
    controls: [],
    headings: [],
  });
  const header = `anydive-tab-v1\n12\n34\nhttps://example.test/watch?secret=private\n${page}`;
  const reader = new BrowserReference({
    enabled: () => true,
    target: () => "/Applications/Microsoft Edge.app",
    context: () => epoch,
    clock: () => now,
    exec: async (...args) => {
      calls.push(args);
      return { stdout: header };
    },
  });
  const options = {
    signal: new AbortController().signal,
    check() {},
    dispatch() {
      dispatched++;
    },
  };
  return {
    reader,
    calls,
    options,
    dispatched: () => dispatched,
    epoch: (v) => {
      epoch = v;
    },
    now: (v) => {
      now = v;
    },
  };
}
test("only explicitly supported Chrome/Edge adapters are generated", () => {
  for (const app of ["Google Chrome", "Microsoft Edge"]) {
    const script = scriptFor(`/Applications/${app}.app`);
    assert.match(script, /anydive-tab-v1/);
    assert.match(script, /mode of front window/);
  }
  assert.equal(scriptFor("/Applications/Safari.app"), null);
});
test("browser commands bind the exact window/tab/full URL privately and expose no executable script", async () => {
  const f = fixture();
  const page = await f.reader.read();
  assert(page.interfaces.includes("media_pause"));
  assert.equal(page.url, "https://example.test/watch");
  assert(!JSON.stringify(page).includes("private"));
  let script;
  f.reader.exec = async (_bin, [, code]) => {
    script = code;
    return { stdout: '{"status":"verified","state":{"paused":true}}' };
  };
  assert.equal(
    (await f.reader.act({ action: "media_pause" }, f.options)).status,
    "verified",
  );
  assert.match(script, /id of front window as text/);
  assert.match(script, /id of active tab/);
  assert.match(script, /secret=private/);
  assert.doesNotMatch(script, /document\.cookie|fetch\(|localStorage/);
  assert.equal(
    (await f.reader.act({ action: "media_pause" }, f.options)).status,
    "not-dispatched",
  );
  assert.equal(f.dispatched(), 1);
});
test("stale tab/goal snapshots cannot authorize an operation", async () => {
  for (const change of [(f) => f.epoch(2), (f) => f.now(6000)]) {
    const f = fixture();
    await f.reader.read();
    change(f);
    assert.equal(
      (await f.reader.act({ action: "media_pause" }, f.options)).status,
      "not-dispatched",
    );
    assert.equal(f.dispatched(), 0);
  }
});
test("changed context after browser dispatch and transport timeout stay unknown", async () => {
  const f = fixture();
  await f.reader.read();
  f.reader.exec = async () => {
    f.epoch(2);
    return { stdout: '{"status":"verified"}' };
  };
  assert.equal(
    (await f.reader.act({ action: "media_pause" }, f.options)).status,
    "unknown",
  );
  await f.reader.read(); // cannot rebind from malformed output
  const g = fixture();
  await g.reader.read();
  g.reader.actionTimeoutMs = 5;
  g.reader.exec = () => new Promise(() => {});
  const keepTestAlive = setTimeout(() => {}, 50);
  try {
    assert.equal(
      (await g.reader.act({ action: "media_pause" }, g.options)).status,
      "unknown",
    );
  } finally {
    clearTimeout(keepTestAlive);
  }
  assert.equal(g.dispatched(), 1);
});
