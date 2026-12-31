const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { parse, planBatch, tool, instructions } = require("../app/pilot/dsl");
const { execute } = require("../app/pilot/execute");

test("application target notation is shared, bounded and does not rewrite quoted literal names", () => {
  for (const action of ["focus", "switch", "open"]) {
    for (const value of [
      "Microsoft Edge",
      "[Microsoft Edge]",
      '["Microsoft Edge"]',
      "APP [Microsoft Edge]",
    ])
      assert.deepEqual(parse(`${action} ${value}`, "darwin"), [
        { action, text: "Microsoft Edge" },
      ]);
    assert.deepEqual(parse(`${action} "[My App]"`, "darwin"), [
      { action, text: "[My App]" },
    ]);
    for (const value of [
      "[]",
      "[ ]",
      "[Microsoft Edge",
      "Microsoft Edge]",
      "[[Microsoft Edge]]",
      '""',
      JSON.stringify("x".repeat(81)),
    ])
      assert.throws(() => parse(`${action} ${value}`, "darwin"));
  }
  assert.deepEqual(parse("focus", "darwin"), [{ action: "focus" }]);
  assert.throws(() => parse("switch", "darwin"));
  assert.deepEqual(parse('type "[Microsoft Edge]"', "darwin"), [
    { action: "type", text: "[Microsoft Edge]" },
  ]);
  assert.doesNotMatch(tool.description + instructions, /focus \[NAME\]/);
  assert.match(tool.description, /neither clicks content nor selects a field/);
});

function fixture({ success = true } = {}) {
  const names = [],
    keys = [];
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf("async function focusProgram(");
  const end = source.indexOf("async function openProgram(", start);
  assert(start >= 0 && end > start);
  const context = {
    mac: true,
    activateProgram: async (name) => {
      names.push(name);
      return success && name === "Microsoft Edge";
    },
    switchProgram: assert.fail,
    driver: { active: assert.fail },
  };
  vm.runInNewContext(source.slice(start, end), context);
  return {
    names,
    keys,
    ctx: {
      focusApp: context.focusProgram,
      point: () => ({ x: 0, y: 0 }),
      bounds: { x: 0, y: 0, width: 1000, height: 1000 },
      driver: { press: (key) => keys.push(key), click: assert.fail },
      mode: "standard",
      taken: () => false,
    },
  };
}

test("recorded focus bracket batch activates the intended app and keeps the next shortcut behind observation", async () => {
  const f = fixture();
  const planned = planBatch("focus [Microsoft Edge]\nhotkey cmd+l", "darwin");
  const receipt = { completed: 0 };
  await execute(planned.steps, f.ctx, new AbortController().signal, receipt);
  assert.deepEqual(f.names, ["Microsoft Edge"]);
  assert.deepEqual(f.keys, []);
  assert.equal(receipt.completed, 1);
  assert.equal(planned.discarded, "hotkey cmd+l");
});

test("failed application activation never opens Spotlight or sends the speculative tail", async () => {
  const f = fixture({ success: false });
  const receipt = { completed: 0 };
  await execute(
    parse("focus Missing\nhotkey cmd+l", "darwin"),
    f.ctx,
    new AbortController().signal,
    receipt,
  );
  assert.deepEqual(f.names, ["Missing"]);
  assert.equal(receipt.failed, "focus");
  assert.equal(receipt.completed, 0);
  assert.match(receipt.error, /Could not activate/);
  assert.deepEqual(f.keys, []);
});

function switchFixture({ known = true, activated = true } = {}) {
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf("async function switchProgram(");
  const end = source.indexOf("async function focusProgram(", start);
  const calls = [],
    reports = [];
  const context = {
    mac: true,
    folders: [],
    process,
    driver: { active: () => 11, bundlePath: () => "/Applications/Browser.app" },
    installed: {
      find: () => (known ? { path: "/Applications/WeChat.app" } : null),
    },
    sameBundle: (a, b) => a === b,
    activateProgram: async (name) => {
      calls.push(["activate", name]);
      return activated;
    },
    spotlightProgram: async (name) => {
      calls.push(["spotlight", name]);
    },
    awaitFrontmost: async () => true,
    activeAppName: () => "WeChat",
    delay: async () => {},
    scheduleWebPrewarm() {},
    diagnose: (event, row) => reports.push(row),
  };
  vm.runInNewContext(source.slice(start, end), context);
  return { calls, reports, run: context.switchProgram };
}

test("named Mac switch directly activates known app instead of opening Spotlight each time", async () => {
  const f = switchFixture();
  await f.run("微信", new AbortController().signal);
  assert.deepEqual(f.calls, [["activate", "微信"]]);
  assert.equal(f.reports.at(-1).method, "launchservices");
});

test("unknown aliases retain Spotlight fallback and cancellation sends no key or activation", async () => {
  const f = switchFixture({ known: false });
  await f.run("微信", new AbortController().signal);
  assert.deepEqual(f.calls, [["spotlight", "微信"]]);
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(f.run("微信", stop.signal), /abort/i);
  assert.equal(f.calls.length, 1);
});

test("native app activation reuses the observed PID without launching or consulting installation discovery", async () => {
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf("async function activateProgram(");
  const end = source.indexOf("async function switchProgram(", start);
  const row = {
    pid: 321,
    name: "Google Chrome",
    bundlePath: "/Users/test/Apps/Google Chrome.app",
  };
  const activations = [];
  let focusable = true;
  const context = {
    mac: true,
    require: (name) => {
      assert.equal(name, "./running-apps");
      return require("../app/running-apps");
    },
    driver: {
      active: () => 88,
      runningApplications: () => [row],
      bundlePath: () => row.bundlePath,
    },
    focusPrevious: async (_ms, signal, pid) => {
      signal?.throwIfAborted();
      activations.push(pid);
      return focusable;
    },
    installed: {
      find: () => assert.fail("live PID must win over app discovery"),
    },
    launch: () => assert.fail("do not launch another instance"),
    launchByName: () => assert.fail("do not launch another instance"),
    Reobserve: Error,
    scheduleWebPrewarm() {},
    previous: 0,
  };
  vm.runInNewContext(source.slice(start, end), context);
  assert(await context.activateProgram("Chrome"));
  assert.deepEqual(activations, [row.pid]);
  assert.equal(context.previous, row.pid);
  focusable = false;
  await assert.rejects(
    context.activateProgram("Chrome"),
    /Could not focus the running/,
  );
  const interrupted = new AbortController();
  interrupted.abort();
  await assert.rejects(context.activateProgram("Chrome", interrupted.signal), {
    name: "AbortError",
  });
  assert.equal(activations.length, 2);
  context.driver.runningApplications = () => [];
  assert.equal(
    await context.activateProgram("Safari", undefined, { existingOnly: true }),
    false,
    "focus must not launch an absent app instead of reusing a running browser",
  );
});
