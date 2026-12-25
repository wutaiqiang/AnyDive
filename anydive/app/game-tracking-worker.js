// Native Vision runs off the main/UI thread. Frames are neither stored nor
// uploaded here. Main owns the input lease and an independent expiry timer.
const { parentPort, workerData } = require("node:worker_threads");
const path = require("node:path");
try {
  const ffi = require("koffi");
  const lib = ffi.load(path.join(workerData.resourcesPath, "Gesture.dylib"));
  const info = lib.func("int32_t anydive_gesture_info(_Out_ void *, int32_t)");
  const detect = lib.func(
    "int32_t anydive_gesture_detect(const void *, int32_t, _Out_ void *, int32_t)",
  );
  const target = lib.func(
    "int32_t anydive_game_target(int32_t, _Out_ void *, int32_t)",
  );
  const read = (fn) => {
    const out = Buffer.alloc(32768);
    const n = fn(out);
    return n > 0 && n <= out.length
      ? JSON.parse(out.toString("utf8", 0, n))
      : null;
  };
  const capability = read((out) => info(out, out.length));
  if (capability?.motionProtocol !== 1) throw Error("Update Gesture.dylib.");
  parentPort.postMessage({ type: "ready" });
  parentPort.on("message", ({ id, image, pid }) => {
    try {
      let result;
      if (image) {
        if (
          typeof image !== "string" ||
          image.length > 700000 ||
          !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image)
        )
          throw Error("Invalid frame");
        const bytes = Buffer.from(
          image.slice(image.indexOf(",") + 1),
          "base64",
        );
        result = read((out) => detect(bytes, bytes.length, out, out.length));
      }
      const window = read((out) => target(pid, out, out.length));
      parentPort.postMessage({
        id,
        target: window,
        hands: result?.tracking || [],
      });
    } catch {
      parentPort.postMessage({ id, error: true });
    }
  });
} catch {
  parentPort.postMessage({ type: "unavailable" });
}
