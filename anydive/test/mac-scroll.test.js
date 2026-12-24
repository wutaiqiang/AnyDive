const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

function load() {
  const decls = [];
  const calls = [];
  const lib = {
    func(...args) {
      const spec = args[0];
      const name = args.length === 1 ? spec.match(/(\w+)\s*\(/)?.[1] : spec;
      decls.push(spec);
      if (name === "CGEventCreateScrollWheelEvent")
        return (...values) => {
          calls.push(values);
          return {};
        };
      if (name === "CGEventCreateMouseEvent") return () => ({});
      if (name === "CGEventPost") return () => {};
      if (name === "CFRelease") return () => {};
      if (name === "CGEventSourceCounterForEventType") return () => 0;
      if (name === "CGEventSourceSecondsSinceLastEventType") return () => 10;
      return () => 0;
    },
  };
  const module = {};
  vm.runInNewContext(
    fs.readFileSync(require.resolve("../app/native"), "utf8"),
    {
      module,
      process: { platform: "darwin", pid: 1 },
      Buffer,
      performance: { now: () => 0 },
      require: (id) =>
        id === "koffi"
          ? { load: () => lib, struct: () => ({}) }
          : require("../app/input-guard"),
    },
  );
  return { driver: module.exports, decls, calls };
}

test("the macOS scroll prototype declares the fixed vertical wheel1 argument", () => {
  const { decls } = load();
  const decl = decls.find((d) => d.includes("CGEventCreateScrollWheelEvent"));
  assert.equal(
    decl,
    "void *CGEventCreateScrollWheelEvent(void *, int, uint32_t, int32_t, ...)",
  );
});

test("macOS scroll passes the vertical delta as the fixed wheel1 argument", () => {
  const { driver, calls } = load();
  // Negative dy scrolls up: wheel1 must carry the sign-flipped value in the
  // fixed argument slot, with wheelCount 1 when there is no horizontal delta.
  driver.scroll(-200, 0);
  assert.deepEqual(calls[0], [null, 0, 1, 200]);
  // Both axes: wheel1 is fixed, wheel2 is the only variadic argument.
  driver.scroll(300, 40);
  assert.deepEqual(calls[1], [null, 0, 2, -300, "int", -40]);
});
