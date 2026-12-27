// Read AppKit's double-click interval, not a hard-coded browser debounce.
// No input events, microphone access or persistent preference changes.
function readDoubleClickMs(ffi = require("koffi")) {
  try {
    ffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
    const objc = ffi.load("/usr/lib/libobjc.A.dylib");
    const cls = objc.func("void *objc_getClass(const char *)");
    const sel = objc.func("void *sel_registerName(const char *)");
    const seconds = objc.func("double objc_msgSend(void *, void *)");
    const event = cls("NSEvent");
    const value = event ? seconds(event, sel("doubleClickInterval")) : NaN;
    return Number.isFinite(value) && value > 0 && value <= 5
      ? Math.ceil(value * 1000)
      : 500;
  } catch {
    return 500;
  }
}
module.exports = { readDoubleClickMs };
