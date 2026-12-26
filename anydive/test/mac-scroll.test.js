const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

function load(options = {}) {
  const decls = [];
  const calls = [];
  const posts = [],
    locations = [],
    released = [];
  const lib = {
    func(...args) {
      const spec = args[0];
      const name = args.length === 1 ? spec.match(/(\w+)\s*\(/)?.[1] : spec;
      decls.push(spec);
      if (name === "CGEventCreateScrollWheelEvent2")
        return (...values) => {
          calls.push(values);
          return options.missing
            ? null
            : { pixels: [values[3], values[4]], point: { x: 0, y: 0 } };
        };
      if (name === "CGEventGetType") return () => options.type ?? 22;
      if (name === "CGEventGetIntegerValueField")
        return (e, field) => (options.pixels || e.pixels)[field === 96 ? 0 : 1];
      if (name === "CGEventGetLocation") return (e) => options.point || e.point;
      if (name === "CGEventGetFlags") return (e) => e.flags;
      if (name === "CGEventSetFlags")
        return (e, mask) => {
          e.flags = mask;
        };
      if (name === "CGEventCreateMouseEvent") return () => ({});
      if (name === "CGEventPost")
        return (tap, e) => {
          posts.push([tap, e]);
          if (options.postError) throw Error("Native post failed");
        };
      if (name === "CGEventSetLocation")
        return (e, p) => {
          locations.push([e, p]);
          e.point = p;
        };
      if (name === "CFRelease") return (e) => released.push(e);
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
  return { driver: module.exports, decls, calls, posts, locations, released };
}

test("macOS scroll uses the nonvariadic three-axis constructor", () => {
  const { decls } = load();
  const decl = decls.find((d) => d.includes("CGEventCreateScrollWheelEvent2"));
  assert.equal(
    decl,
    "void *CGEventCreateScrollWheelEvent2(void *, int, uint32_t, int32_t, int32_t, int32_t)",
  );
  assert(!decl.includes("..."));
});

test("macOS scroll passes the vertical delta as the fixed wheel1 argument", () => {
  const { driver, calls } = load();
  // All three wheels have fixed slots, including a zero unused third wheel.
  driver.scroll(-200, 0);
  assert.deepEqual(calls[0], [null, 0, 1, 200, -0, 0]);
  driver.scroll(300, 40);
  assert.deepEqual(calls[1], [null, 0, 2, -300, -40, 0]);
});

test("mac scroll restores HID ingress with the explicit global DIP position", () => {
  const { driver, posts, locations, released } = load();
  const packet = driver.scroll(380, 0, { x: -530, y: 822 });
  assert.deepEqual(Array.from(packet.pointDelta), [-380, -0]);
  assert.deepEqual(Array.from(packet.location), [-530, 822]);
  assert.equal(packet.builder, "quartz-fixed");
  assert.deepEqual(locations[0][1], { x: -530, y: 822 });
  assert.equal(posts[0][0], 0);
  assert.equal(packet.tap, 0);
  assert.equal(posts[0][1], locations[0][0]);
  assert.equal(released[0], locations[0][0]);
});

test("wheel ingress does not move pointer or keyboard events into the physical takeover channel", () => {
  const { driver, posts } = load();
  const point = { x: 530, y: 822 };
  driver.move(point);
  driver.click(point, "left", 1);
  driver.press("down");
  assert(posts.length > 0);
  assert(posts.every(([tap]) => tap === 1));
  const prior = posts.length;
  driver.scroll(380, 0, point);
  assert.equal(posts.length, prior + 1, "no session+HID double post");
  assert.equal(posts.at(-1)[0], 0);
});

test("bad native wheel type, zero/swapped deltas or wrong location never post or leak an event", () => {
  for (const options of [
    { type: 5 },
    { pixels: [0, 0] },
    { pixels: [0, -300] },
    { point: { x: 99, y: 99 } },
  ]) {
    const { driver, posts, released } = load(options);
    assert.throws(
      () => driver.scroll(300, 0, { x: 40, y: 70 }),
      (error) => error.code === "scroll-native-invalid" && !!error.scrollNative,
    );
    assert.equal(posts.length, 0);
    assert.equal(released.length, 1);
  }
  const f = load({ missing: true });
  assert.throws(() => f.driver.scroll(300, 0), /Could not create/);
  assert.equal(f.posts.length, 0);
  assert.equal(f.released.length, 0);
});

test("post failure retains the inspected packet, releases it and never reposts", () => {
  const { driver, posts, released } = load({ postError: true });
  assert.throws(
    () => driver.scroll(300, 0, { x: 40, y: 70 }),
    (error) => {
      assert.equal(error.code, undefined);
      assert.deepEqual(Array.from(error.scrollNative.pointDelta), [-300, -0]);
      return /Native post failed/.test(error.message);
    },
  );
  assert.equal(posts.length, 1);
  assert.equal(released.length, 1);
});
