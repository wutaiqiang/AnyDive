const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { macAdapter } = require("../app/controls/mac-process");
const { Access } = require("../app/controls/platform");
const { serve } = require("../app/controls/helper");
const { StructuredActions } = require("../app/pilot/structured-actions");
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("AX native loader refuses to run inside the main/test process", () => {
  assert.throws(
    () => require("../app/controls/mac").loadAdapter(),
    /isolated utility process/,
  );
});

function fixture(t) {
  const children = [],
    reports = [];
  let time = 0;
  const adapter = macAdapter({
    clock: () => time,
    report: (row) => reports.push(row),
    fork(file, args, options) {
      assert.equal(file, require.resolve("../app/controls/helper"));
      assert.deepEqual(args, [String(process.pid)]);
      assert.deepEqual(options.env, {});
      assert.deepEqual(options.execArgv, []);
      assert.equal(options.stdio, "ignore");
      assert.equal(options.disclaim, false);
      const child = new EventEmitter();
      child.messages = [];
      child.postMessage = (message) => child.messages.push(message);
      child.killed = 0;
      child.kill = () => {
        child.killed++;
      };
      children.push(child);
      return child;
    },
  });
  t.after(() => adapter.close());
  return {
    adapter,
    children,
    reports,
    advance: () => {
      time += 1001;
    },
  };
}
function reply(child, result, id = child.messages.at(-1).id) {
  child.emit("message", { id, result });
}
async function ready(f) {
  const work = f.adapter.snapshot();
  const child = f.children.at(-1);
  reply(child, { window: "w", controls: [] });
  await work;
  return child;
}

test("cold helper startup has a separate bounded allowance; warm native probes keep the short budget", async (t) => {
  const f = fixture(t);
  assert.equal(f.adapter.budget("snapshot"), 1310);
  assert.equal(f.adapter.budget("editableFocus"), 1520);
  await ready(f);
  assert.equal(f.adapter.budget("snapshot"), 310);
  assert.equal(f.adapter.budget("activate"), 520);
  f.adapter.close();
  assert.equal(f.adapter.budget("snapshot"), 1310);
});

test("AX helper responses are correlated; duplicate and wrong IDs cannot settle the next call", async (t) => {
  const f = fixture(t);
  const child = await ready(f);
  const first = child.messages[0].id;
  const work = f.adapter.matches({
    window: "w",
    check() {
      assert.fail();
    },
  });
  assert(!("check" in child.messages.at(-1).target));
  let done = false;
  work.then(() => {
    done = true;
  });
  reply(child, true, first);
  await tick();
  assert.equal(done, false);
  reply(child, true);
  assert.equal(await work, true);
  assert.equal(child.listenerCount("message"), 0);
});

for (const method of [
  "snapshot",
  "matches",
  "press",
  "activate",
  "focusState",
  "editableFocus",
])
  for (const failure of ["exit", "error", "send"])
    test(`AX ${method}: ${failure} settles only that request, never replays input`, async (t) => {
      const f = fixture(t);
      const child = await ready(f);
      if (failure === "send")
        child.postMessage = () => {
          throw Error("PRIVATE");
        };
      const work = f.adapter[method]({ window: "w" });
      if (failure === "exit") child.emit("exit", 5);
      if (failure === "error")
        child.emit("error", "FatalError", "PRIVATE", "PRIVATE");
      assert.equal(await work, null);
      assert.equal(child.killed, 1);
      assert.equal(child.listenerCount("message"), 0);
      assert.equal(f.children.length, 1);
      assert.equal(
        await f.adapter.snapshot(),
        null,
        "short failure cooldown prevents a fork storm",
      );
      f.advance();
      assert.equal(
        await f.adapter.activate({ window: "old" }),
        null,
        "an action cannot spawn a helper with missing native identities",
      );
      const next = f.adapter.snapshot();
      const replacement = f.children.at(-1);
      reply(child, { window: "stale", controls: [] });
      child.emit("exit", 5);
      reply(replacement, { window: "fresh", controls: [] });
      assert.equal((await next).window, "fresh");
      assert.equal(replacement.killed, 0);
      assert(!JSON.stringify(f.reports).includes("PRIVATE"));
    });

test("AX cancellation kills the isolated helper and ignores late replies; next snapshot can proceed", async (t) => {
  const f = fixture(t),
    controller = new AbortController();
  const work = f.adapter.snapshot({ signal: controller.signal });
  const old = f.children[0];
  controller.abort();
  assert.equal(await work, null);
  assert.equal(old.killed, 1);
  const next = f.adapter.snapshot();
  reply(old, { window: "old" });
  reply(f.children[1], { window: "new" });
  assert.equal((await next).window, "new");
  assert.equal(f.children[1].killed, 0);
});

test("closing pending AX work resolves it, while no native-call fallback is used on startup failure", async (t) => {
  const f = fixture(t);
  const work = f.adapter.snapshot();
  f.adapter.close();
  assert.equal(await work, null);
  const adapter = macAdapter({
    fork() {
      throw Error("PRIVATE");
    },
    report() {},
  });
  assert.equal(await adapter.snapshot(), null);
  assert.equal(await adapter.editableFocus(), null);
});

test("Access deadline returns promptly even when the native helper never responds", async (t) => {
  const f = fixture(t),
    access = new Access(f.adapter, 15);
  assert.equal(await access.run("snapshot"), null);
  assert.equal(f.children[0].killed, 1);
  assert.equal(f.children[0].listenerCount("message"), 0);
});

test("helper boundary rejects expired and unsupported work without touching native code", async () => {
  const port = new EventEmitter(),
    replies = [],
    calls = [];
  let now = 100;
  port.postMessage = (message) => replies.push(message);
  serve(
    port,
    {
      snapshot: ({ signal }) => {
        calls.push("snapshot");
        now = 200;
        assert.equal(signal.aborted, true);
        return { window: "too late" };
      },
    },
    () => now,
  );
  for (const data of [
    { id: 1, method: "snapshot", target: {}, expiresAt: 99 },
    { id: 2, method: "dispose", target: {}, expiresAt: 150 },
    { id: 3, method: "constructor", target: {}, expiresAt: 150 },
    { id: 4, method: "snapshot", target: {}, expiresAt: Infinity },
    { id: 5, method: "snapshot", target: {}, expiresAt: 50000 },
  ])
    port.emit("message", { data });
  assert.deepEqual(calls, []);
  port.emit("message", {
    data: { id: 6, method: "snapshot", target: {}, expiresAt: 150 },
  });
  await tick();
  assert.deepEqual(calls, ["snapshot"]);
  assert.equal(replies.length, 6);
  assert(replies.every((r) => r.result === null));
});

test("snapshot helper loss leaves keyboard/visual fallback available; dispatch loss remains unknown", async (t) => {
  for (const crashAt of ["snapshot", "activate"]) {
    const f = fixture(t);
    const access = new Access(f.adapter, 1000);
    const router = new StructuredActions({
      access,
      foreground: () => "Browser",
      context: () => 1,
    });
    let dispatches = 0;
    const work = router.run(
      { action: "activate", text: "button:Search" },
      {
        signal: new AbortController().signal,
        check() {},
        dispatch() {
          dispatches++;
        },
      },
    );
    const child = f.children[0];
    if (crashAt === "activate") {
      reply(child, {
        window: "w",
        controls: [{ id: "c", role: "button", name: "Search" }],
      });
      await tick();
      assert.equal(child.messages.at(-1).method, "matches");
      reply(child, true);
      await tick();
      assert.equal(child.messages.at(-1).method, "activate");
    }
    child.emit("exit", 5);
    const result = await work;
    assert.equal(
      result.status,
      crashAt === "snapshot" ? "not-dispatched" : "unknown",
    );
    assert.equal(dispatches, crashAt === "snapshot" ? 0 : 1);
    assert.equal(f.children.length, 1);
  }
});

test(
  "real child native-signal exit does not kill the parent or poison the next snapshot",
  { timeout: 10000 },
  async (t) => {
    const { spawn } = require("node:child_process");
    const children = [],
      exits = [];
    let time = 0;
    const adapter = macAdapter({
      clock: () => time,
      report() {},
      fork() {
        const crash = children.length === 0;
        const source = crash
          ? `process.on('message', () => ${process.platform === "win32" ? "process.exit(23)" : "process.kill(process.pid, 'SIGTRAP')"});`
          : "process.on('message', ({id}) => process.send({id,result:{window:'fresh',controls:[]}}));";
        const args = [process.execPath, "-e", source];
        const child =
          process.platform === "win32"
            ? spawn(args[0], args.slice(1), {
                stdio: ["ignore", "ignore", "ignore", "ipc"],
                env: {},
              })
            : spawn(
                "/bin/bash",
                ["-c", 'ulimit -c 0; exec "$@"', "ax-test", ...args],
                {
                  stdio: ["ignore", "ignore", "ignore", "ipc"],
                  env: {},
                },
              );
        child.postMessage = (data) => child.send(data);
        child.once("exit", (code, signal) => exits.push({ code, signal }));
        children.push(child);
        return child;
      },
    });
    t.after(() => {
      adapter.close();
      for (const child of children) child.kill();
    });
    assert.equal(await adapter.snapshot(), null);
    assert.equal(exits.length, 1);
    if (process.platform !== "win32") assert.equal(exits[0].signal, "SIGTRAP");
    time += 1001;
    assert.equal((await adapter.snapshot()).window, "fresh");
    assert.equal(children.length, 2);
  },
);
