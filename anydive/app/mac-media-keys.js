// AppKit media events, NOT F10/F11/F12 or ANSI keyboard key codes. The latter
// depend on Fn preferences and do not represent consumer/media keys.
// Codes: Apple's IOHIDSystem ev_keymap.h (NX_KEYTYPE_SOUND_UP/DOWN/MUTE).
const codes = Object.freeze({ volumeup: 0, volumedown: 1, mute: 7 });
function mediaEvent(name, down) {
  if (!Object.hasOwn(codes, name) || typeof down !== "boolean")
    throw Error("Unsupported media key.");
  const flags = down ? 0xa00 : 0xb00;
  return {
    type: 14,
    subtype: 8,
    flags,
    data1: (codes[name] << 16) | flags,
    data2: -1,
  };
}

function createMacMediaKeys(ffi) {
  ffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
  const objc = ffi.load("/usr/lib/libobjc.A.dylib");
  const cg = ffi.load(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
  );
  const cls = objc.func("void *objc_getClass(const char *)");
  const sel = objc.func("void *sel_registerName(const char *)");
  const object = objc.func("void *objc_msgSend(void *, void *)");
  const drain = objc.func("void objc_msgSend(void *, void *)");
  const point = ffi.struct("AnyDiveMediaPoint", { x: "double", y: "double" });
  const make = objc.func("objc_msgSend", "void *", [
    "void *",
    "void *",
    "unsigned long",
    point,
    "unsigned long",
    "double",
    "long",
    "void *",
    "short",
    "long",
    "long",
  ]);
  const post = cg.func("void CGEventPost(int, void *)");
  const makeSelector = sel(
    "otherEventWithType:location:modifierFlags:timestamp:windowNumber:context:subtype:data1:data2:",
  );
  return (name) => {
    // Own the autorelease pool, not the borrowed NSEvent.CGEvent.
    const pool = object(cls("NSAutoreleasePool"), sel("new"));
    try {
      const events = [true, false].map((down) => {
        const e = mediaEvent(name, down);
        const event = make(
          cls("NSEvent"),
          makeSelector,
          e.type,
          { x: 0, y: 0 },
          e.flags,
          0,
          0,
          null,
          e.subtype,
          e.data1,
          e.data2,
        );
        const native = event && object(event, sel("CGEvent"));
        if (!native) throw Error("Could not create media key event.");
        return native;
      });
      // Construct both before dispatch, and release even if posting down
      // fails. Do not leave a held media key after partial native failure.
      try {
        post(1, events[0]);
      } finally {
        post(1, events[1]);
      }
    } finally {
      if (pool) drain(pool, sel("drain"));
    }
    // Dispatch receipt only; the output device may not support software volume.
    return { dispatched: true, key: name };
  };
}
module.exports = { createMacMediaKeys, mediaEvent, codes };
