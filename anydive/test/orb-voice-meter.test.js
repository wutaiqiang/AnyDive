const test = require("node:test");
const assert = require("node:assert/strict");
const { bands, create } = require("../app/orb-voice-meter");

function fixture() {
  const keys = [],
    callbacks = new Map(),
    connections = [],
    listeners = new Map();
  let id = 0,
    reads = 0,
    amplitude = 0;
  const reduced = {
    matches: false,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
  };
  const context = {
    sampleRate: 24000,
    state: "running",
    createAnalyser: () => analyzer,
  };
  const analyzer = {
    context,
    frequencyBinCount: 256,
    getByteFrequencyData(bytes) {
      reads++;
      bytes.fill(amplitude);
    },
  };
  const source = {
    connect: (node) => connections.push(["connect", node]),
    disconnect: (...args) => connections.push(["disconnect", ...args]),
  };
  const svg = {
    ownerDocument: {
      createElementNS: () => ({
        attributes: {},
        setAttribute(key, value) {
          this.attributes[key] = value;
        },
      }),
    },
    append: (key) => keys.push(key),
  };
  const meter = create(svg, {
    raf: (fn) => {
      callbacks.set(++id, fn);
      return id;
    },
    cancel: (key) => callbacks.delete(key),
    reduced,
  });
  return {
    meter,
    keys,
    callbacks,
    context,
    analyzer,
    source,
    connections,
    reduced,
    heights: () => keys.map((key) => 10 - Number(key.attributes.y2)),
    reads: () => reads,
    loud: (value) => {
      amplitude = value;
    },
    step(time) {
      const pending = [...callbacks.values()];
      callbacks.clear();
      pending.forEach((fn) => fn(time));
    },
    motion(value) {
      reduced.matches = value;
      listeners.get("change")?.();
    },
    listeners,
  };
}

test("32 mirrored keys react to real frequency bands, not random or elapsed-time rhythms", () => {
  assert.deepEqual(bands(new Uint8Array(256), 24000, 512), Array(32).fill(0));
  assert.deepEqual(bands(null, 24000, 512), Array(32).fill(0));
  const bytes = new Uint8Array(256);
  bytes[12] = 255;
  const values = bands(bytes, 24000, 512);
  assert(values.some((n) => n > 0.9));
  assert(values.some((n) => n === 0));
  assert.deepEqual(values.slice(16), values.slice(0, 16).reverse());
});

test("speech protrudes quickly, silence settles smoothly and idle never fabricates movement", () => {
  const f = fixture();
  f.meter.setActive(true);
  assert.equal(f.callbacks.size, 0, "no analyser, no sampling loop");
  f.meter.attach(f.context, f.source);
  for (const time of [0, 34, 68]) f.step(time);
  assert(f.heights().every((value) => Math.abs(value - 1.4) < 0.001));
  f.loud(255);
  f.step(102);
  const rise = f.heights()[0];
  assert(rise > 3 && rise < 6.4);
  f.step(136);
  const peak = f.heights()[0];
  assert(peak > rise);
  f.loud(0);
  f.step(170);
  assert(
    f.heights()[0] < peak && f.heights()[0] > 1.4,
    "release is not a jump cut",
  );
  for (let time = 204; time < 1600; time += 34) f.step(time);
  assert(f.heights().every((value) => Math.abs(value - 1.4) < 0.001));
  f.meter.destroy();
});

test("rendering is capped at 30 Hz, visibility/voice stop immediately and only its own audio tap is disconnected", () => {
  const f = fixture();
  f.meter.attach(f.context, f.source);
  assert.equal(f.callbacks.size, 0);
  f.meter.setActive(true);
  f.loud(255);
  for (let time = 0; time <= 100; time += 5) f.step(time);
  assert.equal(f.reads(), 3);
  f.meter.setActive(false);
  assert.equal(f.callbacks.size, 0);
  assert(f.heights().every((value) => Math.abs(value - 1.4) < 0.001));
  f.meter.setActive(true);
  f.meter.disconnect();
  assert.equal(f.callbacks.size, 0);
  assert.deepEqual(f.connections, [
    ["connect", f.analyzer],
    ["disconnect", f.analyzer],
  ]);
});

test("reduced motion leaves short static ticks; resuming never changes microphone ownership", () => {
  const f = fixture();
  f.meter.attach(f.context, f.source);
  f.meter.setActive(true);
  f.loud(255);
  f.step(0);
  f.motion(true);
  assert.equal(f.callbacks.size, 0);
  assert(f.heights().every((value) => Math.abs(value - 1.4) < 0.001));
  const before = f.reads();
  f.step(100);
  assert.equal(f.reads(), before);
  f.motion(false);
  assert.equal(f.callbacks.size, 1);
  f.step(200);
  assert(f.heights()[0] > 1.4);
  f.meter.destroy();
  assert.equal(f.listeners.size, 0);
  assert.equal(f.callbacks.size, 0);
});

test("suspended or failed audio cannot leave frozen tall bars or break the microphone", () => {
  const f = fixture();
  f.meter.attach(f.context, f.source);
  f.meter.setActive(true);
  f.loud(255);
  f.step(0);
  f.context.state = "suspended";
  for (let time = 34; time <= 1400; time += 34) f.step(time);
  assert.equal(f.reads(), 1);
  assert(f.heights().every((value) => Math.abs(value - 1.4) < 0.001));
  assert.doesNotThrow(() =>
    f.meter.attach(
      {
        createAnalyser() {
          throw Error("unavailable");
        },
      },
      f.source,
    ),
  );
  assert.equal(f.callbacks.size, 0);
  f.meter.destroy();
});
