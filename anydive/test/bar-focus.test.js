const test = require("node:test");
const { geometry: orb } = require("../app/orb-composer");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { BarPresentation } = require("../app/bar-presentation");

const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
const start = source.indexOf("function releasePresentationFocus() {");
const end = source.indexOf("function clearStaleBarFocus()", start);
assert(start >= 0 && end > start);

function fixture({ focused = true, destroyed = false } = {}) {
  const calls = [];
  let bounds = { x: 0, y: 0, width: 480, height: 300 };
  const window = {
    isDestroyed: () => destroyed,
    isFocused: () => focused,
    getBounds: () => ({ ...bounds }),
    setBounds: (next) => (bounds = next),
    setIgnoreMouseEvents() {},
    blur() {
      calls.push("blur");
      focused = false;
    },
  };
  const ctx = {
    bar: window,
    // A stale prior app must never be queried or activated by collapse.
    previous: 12345,
    driver: { active: assert.fail, focus: assert.fail },
    focusPrevious: assert.fail,
    release: assert.fail,
  };
  vm.runInNewContext(source.slice(start, end), ctx);
  const presentation = new BarPresentation({
    window,
    layout: {
      place: (_area, current, height, _settings, mode) => ({
        ...current,
        width: mode === "orb" ? orb.width : 480,
        height,
      }),
    },
    area: () => ({ x: 0, y: 0, width: 1200, height: 900 }),
    cursor: () => ({ x: 32, y: 32 }),
    notify: (value) => calls.push(value ? "collapsed" : "expanded"),
    release: ctx.releasePresentationFocus,
  });
  return { presentation, calls, ctx, window };
}

test("manual collapse releases only AnyDive's focus, never a stale external app", () => {
  const f = fixture();
  assert.equal(f.presentation.setImmersive(true), true);
  assert.deepEqual(f.calls, ["collapsed", "blur"]);
  assert.equal(f.window.getBounds().width, orb.width);
  assert.equal(f.ctx.previous, 12345);
  assert.equal(f.presentation.setImmersive(true), false);
  assert.deepEqual(f.calls, ["collapsed", "blur"]);
});

test("automatic collapse preserves an already focused webpage and expand never restores an old app", () => {
  const f = fixture({ focused: false });
  f.presentation.autoImmerse();
  assert.deepEqual(f.calls, ["collapsed"]);
  f.presentation.setImmersive(false);
  assert.deepEqual(f.calls, ["collapsed", "expanded"]);
});

test("presentation release tolerates a closed window and production wiring cannot use action focus recovery", () => {
  const f = fixture({ destroyed: true });
  f.ctx.releasePresentationFocus();
  f.ctx.bar = null;
  f.ctx.releasePresentationFocus();
  assert.deepEqual(f.calls, []);
  const begin = source.indexOf("presentation = new BarPresentation({");
  const end = source.indexOf(
    "const park = visibility.park.bind(visibility);",
    begin,
  );
  assert(begin >= 0 && end > begin);
  const wiring = source.slice(begin, end);
  assert.match(wiring, /release: releasePresentationFocus,/);
  assert.doesNotMatch(wiring, /void release\(\)/);
  // Real keyboard/wheel dispatch retains its separate target-focus contract.
  assert.match(source, /async function ensureTargetFocus\(signal\)/);
  assert.match(source, /return focusPrevious\(240, signal\)/);
});
