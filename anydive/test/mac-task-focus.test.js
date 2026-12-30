const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
function fixture({ active = 1, previous = 7, available = true } = {}) {
  const calls = [];
  let focused = active === 1;
  let now = 0;
  const ctx = {
    process: { pid: 1 },
    mac: true,
    windows: false,
    linux: false,
    previous,
    scoped: () => false,
    callMode: false,
    permissionState: () => ({ screen: "ready" }),
    performance: { now: () => now },
    delay: async (ms) => {
      now += ms;
    },
    bar: {
      isDestroyed: () => false,
      isFocused: () => focused,
      blur() {
        calls.push("blur");
        focused = false;
      },
      hide: assert.fail,
      showInactive: assert.fail,
    },
    driver: {
      active: () => active,
      focus(pid) {
        calls.push(["focus", pid]);
        // Reproduces activation being ignored while our key window owns focus.
        if (!focused && available) active = pid;
      },
      bundlePath: () => "",
    },
    activatePath: assert.fail,
    prepare: assert.fail,
  };
  const start = source.indexOf("function rememberFrontmost() {");
  const end = source.indexOf("function clearStaleBarFocus()", start);
  assert(start > 0 && end > start);
  vm.runInNewContext(source.slice(start, end), ctx);
  const begin = source.indexOf("    async prepare(signal) {");
  const finish = source.indexOf("    restoreVisibility:", begin);
  assert(begin > 0 && finish > begin);
  vm.runInNewContext(
    `taskPrepare = ({${source.slice(begin, finish)}}).prepare`,
    ctx,
  );
  return { ctx, calls, active: () => active };
}

test("Mac task preparation releases only its own focus before the first capture/plan", async () => {
  const f = fixture();
  await f.ctx.taskPrepare(new AbortController().signal);
  assert.deepEqual(f.calls, ["blur", ["focus", 7]]);
  assert.equal(f.active(), 7);
  assert.equal(
    await f.ctx.ensureTargetFocus(new AbortController().signal),
    true,
  );
  assert.equal(f.calls.length, 2, "keys do not repeatedly activate the app");
});

test("already foreground external app is preserved instead of restoring an old task", async () => {
  const f = fixture({ active: 9 });
  await f.ctx.taskPrepare(new AbortController().signal);
  assert.deepEqual(f.calls, []);
  assert.equal(f.ctx.previous, 9);
  assert.equal(f.active(), 9);
});

test("per-input recovery releases AnyDive focus and verifies the remembered PID", async () => {
  const f = fixture();
  assert.equal(
    await f.ctx.ensureTargetFocus(new AbortController().signal),
    true,
  );
  assert.deepEqual(f.calls, ["blur", ["focus", 7]]);
});

test("missing or unavailable target never gets guessed or certified", async () => {
  for (const options of [{ previous: 0 }, { available: false }]) {
    const f = fixture(options);
    assert.equal(
      await f.ctx.ensureTargetFocus(new AbortController().signal),
      false,
    );
    assert.equal(f.active(), 1);
  }
});

test("cancelled preparation and focus recovery cannot blur or activate a window", async () => {
  const f = fixture();
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(f.ctx.taskPrepare(stop.signal), /abort/i);
  await assert.rejects(f.ctx.ensureTargetFocus(stop.signal), /abort/i);
  assert.deepEqual(f.calls, []);
});
