const path = require("node:path");
let binding;
let capability;

function nativeGesture() {
  if (binding !== undefined) return binding;
  if (process.platform !== "darwin") return (binding = null);
  try {
    const ffi = require("koffi");
    const lib = ffi.load(path.join(process.resourcesPath, "Gesture.dylib"));
    binding = {
      info: lib.func("int32_t anydive_gesture_info(_Out_ void *, int32_t)"),
      detect: lib.func(
        "int32_t anydive_gesture_detect(const void *, int32_t, _Out_ void *, int32_t)",
      ),
    };
  } catch {
    binding = null;
  }
  return binding;
}

function available(native = nativeGesture()) {
  if (!native) return false;
  if (capability !== undefined) return capability;
  try {
    const buffer = Buffer.alloc(1024);
    const size = native.info(buffer, buffer.length);
    if (size <= 0 || size > buffer.length) return (capability = false);
    capability =
      JSON.parse(buffer.toString("utf8", 0, size)).available === true;
    return capability;
  } catch {
    return (capability = false);
  }
}

function detect(dataUrl, native = nativeGesture()) {
  if (!native || typeof dataUrl !== "string") return null;
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  let bytes;
  try {
    bytes = Buffer.from(dataUrl.slice(comma + 1), "base64");
  } catch {
    return null;
  }
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) return null;
  try {
    const out = Buffer.alloc(32768);
    const size = native.detect(bytes, bytes.length, out, out.length);
    if (size <= 0 || size > out.length) return null;
    const value = JSON.parse(out.toString("utf8", 0, size));
    return value && Array.isArray(value.hands) ? value : null;
  } catch {
    return null;
  }
}

module.exports = { available, detect, nativeGesture };
