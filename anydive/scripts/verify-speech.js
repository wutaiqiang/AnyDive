// Exercise the shipped C ABI on each macOS architecture without requesting
// privacy consent or using a runner's microphone.
const assert = require("node:assert/strict");
const ffi = require("koffi");
const lib = ffi.load(process.argv[2]);
const begin = lib.func("bool anydive_speech_begin(uint32_t, uint32_t)");
const audio = lib.func(
  "bool anydive_speech_audio(uint32_t, uint32_t, const void *, int32_t)",
);
const read = lib.func(
  "int32_t anydive_speech_read(uint32_t, _Out_ void *, int32_t)",
);
const end = lib.func("void anydive_speech_end(uint32_t, uint32_t)");
const cancel = lib.func("void anydive_speech_cancel(uint32_t)");
const close = lib.func("void anydive_speech_close(uint32_t)");
lib.func("void anydive_speech_open(uint32_t, const char *, bool)");
assert.equal(begin(1, 1), false);
assert.equal(audio(1, 1, Buffer.alloc(960), 480), false);
assert.equal(audio(1, 1, Buffer.alloc(960), 0), false);
assert.equal(read(1, Buffer.alloc(65536), 65536), 0);
end(1, 1);
cancel(1);
close(1);
close(1);
console.log("Speech native ABI verified · " + process.arch);
