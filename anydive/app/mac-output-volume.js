// A temporary output-volume lease. Never restore by sending N volume-up keys:
// saturation, manual edits and output-device switches make that irreversible.
const EPSILON = 0.002;
class OutputVolume {
  constructor(api) {
    this.api = api;
  }
  lower(target = 0.03) {
    if (!Number.isFinite(target) || target < 0 || target > 1)
      throw Error("Invalid duck level.");
    const api = this.api,
      device = api.device();
    if (!device || api.muted(device) === true) return null;
    const elements = api.writable(device, 0)
      ? [0]
      : [1, 2].filter((element) => api.writable(device, element));
    if (!elements.length) throw Error("Output volume is not adjustable.");
    const lease = {
      device,
      muted: api.muted(device),
      values: elements.map((element) => ({
        element,
        before: api.read(device, element),
      })),
    };
    if (
      lease.values.some(
        ({ before }) => !Number.isFinite(before) || before < 0 || before > 1,
      )
    )
      throw Error("Invalid output volume.");
    const peak = Math.max(...lease.values.map((v) => v.before));
    if (peak <= target) return null;
    const ratio = target / peak;
    try {
      for (const value of lease.values) {
        if (api.device() !== device || api.muted(device) !== lease.muted)
          throw Error("Output device changed.");
        const requested = value.before * ratio;
        api.write(device, value.element, requested);
        value.applied = requested;
        const actual = api.read(device, value.element);
        // Keep the requested value on a failed read so rollback remains
        // compare-before-write rather than blindly raising an unknown level.
        if (
          !Number.isFinite(actual) ||
          actual < 0 ||
          actual > value.before + EPSILON
        )
          throw Error("Output volume did not decrease.");
        value.applied = actual;
      }
      if (Math.max(...lease.values.map((v) => v.applied)) >= peak - EPSILON)
        throw Error("Output volume did not decrease.");
      return lease;
    } catch (error) {
      try {
        this.restore(lease);
      } catch {
        // Preserve the compare-before-restore lease for a bounded retry.
        error.volumeLease = lease;
      }
      throw error;
    }
  }
  restore(lease) {
    const api = this.api;
    if (
      !lease ||
      api.device() !== lease.device ||
      api.muted(lease.device) !== lease.muted
    )
      return false;
    // A manual change to either channel wins over the whole lease. Do not
    // disturb the user's balance or reconnect an output they just switched.
    const values = lease.values.filter(
      (v) => Number.isFinite(v.applied) && !v.restored,
    );
    if (
      values.some((v) => {
        const current = api.read(lease.device, v.element);
        return (
          !Number.isFinite(current) || Math.abs(current - v.applied) > EPSILON
        );
      })
    )
      return false;
    for (const value of values) {
      if (
        api.device() !== lease.device ||
        api.muted(lease.device) !== lease.muted
      )
        return false;
      api.write(lease.device, value.element, value.before);
      value.restored = true;
    }
    return values.length > 0;
  }
}

function createMacOutputVolume(ffi) {
  const lib = ffi.load(
    "/System/Library/Frameworks/CoreAudio.framework/CoreAudio",
  );
  const get = lib.func(
    "int AudioObjectGetPropertyData(uint32_t, const void *, uint32_t, const void *, void *, void *)",
  );
  const set = lib.func(
    "int AudioObjectSetPropertyData(uint32_t, const void *, uint32_t, const void *, uint32_t, const void *)",
  );
  const writable = lib.func(
    "int AudioObjectIsPropertySettable(uint32_t, const void *, void *)",
  );
  const fourCC = (s) => Buffer.from(s).readUInt32BE(0);
  const address = (selector, scope = "outp", element = 0) => {
    const bytes = Buffer.alloc(12);
    bytes.writeUInt32LE(fourCC(selector), 0);
    bytes.writeUInt32LE(fourCC(scope), 4);
    bytes.writeUInt32LE(element, 8);
    return bytes;
  };
  const read = (device, selector, scope, element, float = false) => {
    const size = Buffer.alloc(4),
      value = Buffer.alloc(4);
    size.writeUInt32LE(4);
    if (
      get(device, address(selector, scope, element), 0, null, size, value) ||
      size.readUInt32LE() !== 4
    )
      throw Error("Could not read output volume.");
    return float ? value.readFloatLE() : value.readUInt32LE();
  };
  return new OutputVolume({
    device: () => read(1, "dOut", "glob", 0),
    muted(device) {
      try {
        return read(device, "mute", "outp", 0) === 1;
      } catch {
        return null;
      }
    },
    writable(device, element) {
      const value = Buffer.alloc(1);
      return (
        writable(device, address("volm", "outp", element), value) === 0 &&
        value[0] === 1
      );
    },
    read: (device, element) => read(device, "volm", "outp", element, true),
    write(device, element, level) {
      const value = Buffer.alloc(4);
      value.writeFloatLE(level);
      if (set(device, address("volm", "outp", element), 0, null, 4, value))
        throw Error("Could not lower output volume.");
    },
  });
}
module.exports = { OutputVolume, createMacOutputVolume };
