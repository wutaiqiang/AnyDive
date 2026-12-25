// Exercise the shipped Gesture C ABI without requiring a camera or a hand.
const assert = require("node:assert/strict");
const ffi = require("koffi");
const lib = ffi.load(process.argv[2]);
const info = lib.func("int32_t anydive_gesture_info(_Out_ void *, int32_t)");
const detect = lib.func(
  "int32_t anydive_gesture_detect(const void *, int32_t, _Out_ void *, int32_t)",
);
const infoBuffer = Buffer.alloc(1024);
const size = info(infoBuffer, infoBuffer.length);
assert.ok(size > 0 && size < infoBuffer.length);
const capability = JSON.parse(infoBuffer.toString("utf8", 0, size));
assert.equal(capability.available, true);
assert.equal(capability.framework, "Vision");
assert.equal(capability.motionProtocol, 1);
const target = lib.func(
  "int32_t anydive_game_target(int32_t, _Out_ void *, int32_t)",
);
assert.ok(target(0, Buffer.alloc(1024), 1024) < 0);
assert.equal(detect(Buffer.alloc(0), 0, Buffer.alloc(1024), 1024), -1);
assert.ok(
  detect(Buffer.from("not an image"), 12, Buffer.alloc(1024), 1024) < 0,
);
console.log("Gesture native ABI verified · " + process.arch);
