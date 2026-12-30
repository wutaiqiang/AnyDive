// Packaging check only: no monitoring, input, screenshots or permission prompt.
const assert = require("node:assert/strict");
const lib = require("koffi").load(process.argv[2]);
lib.func("int32_t anydive_pointer_start(void)");
const stop = lib.func("void anydive_pointer_stop(void)");
const read = lib.func("int32_t anydive_pointer_read(_Out_ double *, int32_t)");
const now = lib.func("double anydive_pointer_time(void)");
lib.func("int64_t anydive_clipboard_change_count(void)");
assert(Number.isFinite(now()) && now() >= 0);
assert.equal(read(new Float64Array(6), 6), 0);
stop();
console.log(
  "DesktopInput ABI and idle read verified; real mouse monitoring requires a Mac UI test.",
);
