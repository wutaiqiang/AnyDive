const test = require("node:test");
const assert = require("node:assert/strict");
const {
  OutputVolume,
  createMacOutputVolume,
} = require("../app/mac-output-volume");

function fixture(stereo = false) {
  const state = {
    device: 7,
    muted: false,
    levels: stereo ? { 1: 0.6, 2: 0.4 } : { 0: 0.6 },
    writes: [],
  };
  const api = {
    device: () => state.device,
    muted: () => state.muted,
    writable: (_device, element) => Object.hasOwn(state.levels, element),
    read: (_device, element) => state.levels[element],
    write(device, element, value) {
      state.writes.push({ device, element, value });
      state.levels[element] = value;
    },
  };
  return { state, api, volume: new OutputVolume(api) };
}

test("low-volume lease restores exact levels and stereo balance without touching mute", () => {
  for (const stereo of [false, true]) {
    const { state, volume } = fixture(stereo);
    const before = { ...state.levels };
    const lease = volume.lower();
    assert.equal(Math.max(...Object.values(state.levels)), 0.03);
    assert.equal(state.muted, false);
    assert(volume.restore(lease));
    assert.deepEqual(state.levels, before);
    assert(!volume.restore(lease), "restoration is compare-before-write");
  }
});

test("manual volume/mute changes and a switched output win over automatic restoration", () => {
  for (const change of [
    (s) => (s.levels[0] = 0.2),
    (s) => (s.muted = true),
    (s) => (s.device = 8),
    (s) => (s.levels[0] = NaN),
  ]) {
    const { state, volume } = fixture();
    const lease = volume.lower();
    change(state);
    const count = state.writes.length;
    assert.equal(volume.restore(lease), false);
    assert.equal(state.writes.length, count);
  }
});

test("quiet/muted output is never raised, and unsupported devices do not get blind media keys", () => {
  for (const muted of [false, true]) {
    const { state, volume } = fixture();
    state.levels[0] = 0.01;
    state.muted = muted;
    assert.equal(volume.lower(), null);
    assert.equal(state.writes.length, 0);
  }
  const f = fixture();
  f.state.levels = {};
  assert.throws(() => f.volume.lower(), /not adjustable/);
  assert.equal(f.state.writes.length, 0);
});

test("a second-channel failure rolls back only the successfully lowered first channel", () => {
  const { state, api, volume } = fixture(true);
  const write = api.write;
  api.write = (device, element, value) => {
    if (element === 2) throw Error("device disappeared");
    write(device, element, value);
  };
  assert.throws(() => volume.lower(), /device disappeared/);
  assert.deepEqual(state.levels, { 1: 0.6, 2: 0.4 });
});

test("CoreAudio binding uses fixed-width property addresses and scalar Float32 values", () => {
  let level = 0.5;
  const signatures = [];
  const ffi = {
    load(name) {
      assert.match(name, /CoreAudio/);
      return {
        func(signature) {
          signatures.push(signature);
          return (device, address, ...args) => {
            assert.equal(address.length, 12);
            const selector = address.readUInt32LE(0);
            const fourCC = (s) => Buffer.from(s).readUInt32BE();
            if (signature.includes("IsPropertySettable")) {
              assert.equal(args[0].length, 1);
              args[0][0] = 1;
            } else if (signature.includes("GetPropertyData")) {
              assert.equal(args[0], 0);
              assert.equal(args[1], null);
              const value = args[3];
              if (selector === fourCC("dOut")) {
                assert.equal(device, 1);
                assert.equal(address.readUInt32LE(4), fourCC("glob"));
                value.writeUInt32LE(7);
              } else if (selector === fourCC("mute")) value.writeUInt32LE(0);
              else {
                assert.equal(device, 7);
                assert.equal(selector, fourCC("volm"));
                assert.equal(address.readUInt32LE(4), fourCC("outp"));
                value.writeFloatLE(level);
              }
            } else {
              assert.equal(args[2], 4);
              level = args[3].readFloatLE();
            }
            return 0;
          };
        },
      };
    },
  };
  const volume = createMacOutputVolume(ffi);
  const lease = volume.lower();
  assert(Math.abs(level - 0.03) < 0.000001);
  assert(volume.restore(lease));
  assert.equal(level, 0.5);
  assert.equal(signatures.length, 3);
});

test("a partial stereo restoration can retry without overwriting an already restored channel", () => {
  const { state, api, volume } = fixture(true);
  const lease = volume.lower();
  const write = api.write;
  let fail = true;
  api.write = (device, element, value) => {
    if (element === 2 && fail) {
      fail = false;
      throw Error("transient device error");
    }
    write(device, element, value);
  };
  assert.throws(() => volume.restore(lease), /transient/);
  assert.equal(state.levels[1], 0.6);
  assert(volume.restore(lease));
  assert.deepEqual(state.levels, { 1: 0.6, 2: 0.4 });
});

test("invalid target volumes never reach CoreAudio", () => {
  const { state, volume } = fixture();
  for (const target of [NaN, Infinity, -1, 2])
    assert.throws(() => volume.lower(target));
  assert.deepEqual(state.writes, []);
});
