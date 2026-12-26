const test = require("node:test");
const assert = require("node:assert/strict");
const { mediaEvent, createMacMediaKeys } = require("../app/mac-media-keys");

test("media key packets use Apple consumer-key data, not ANSI F-key codes", () => {
  assert.deepEqual(mediaEvent("volumedown", true), {
    type: 14,
    subtype: 8,
    flags: 0xa00,
    data1: 0x10a00,
    data2: -1,
  });
  assert.equal(mediaEvent("volumedown", false).data1, 0x10b00);
  assert.equal(mediaEvent("mute", true).data1, 0x70a00);
  assert.throws(() => mediaEvent("f11", true));
});
test("native media down/up are posted with a bounded autorelease pool", () => {
  const created = [],
    posted = [],
    drained = [];
  let fail = false;
  const ffi = {
    struct: () => "point",
    load: () => ({
      func(signature) {
        if (signature === "objc_msgSend")
          return (...args) => {
            created.push(args);
            return fail ? null : { event: created.length };
          };
        if (/objc_getClass|sel_registerName/.test(signature)) return (x) => x;
        if (/void \*objc_msgSend/.test(signature))
          return (receiver, selector) =>
            selector === "new" ? "pool" : receiver;
        if (/void objc_msgSend/.test(signature))
          return (...x) => drained.push(x);
        if (/CGEventPost/.test(signature)) return (...x) => posted.push(x);
        throw Error(signature);
      },
    }),
  };
  const press = createMacMediaKeys(ffi);
  assert.deepEqual(press("volumedown"), {
    dispatched: true,
    key: "volumedown",
  });
  assert.equal(created.length, 2);
  assert.equal(created[0][8], 8);
  assert.equal(created[0][9], 0x10a00);
  assert.equal(created[1][9], 0x10b00);
  assert.deepEqual(
    posted.map(([tap]) => tap),
    [1, 1],
  );
  assert.deepEqual(drained, [["pool", "drain"]]);
  fail = true;
  assert.throws(() => press("volumeup"), /Could not create/);
  assert.equal(posted.length, 2, "failed event is never posted");
  assert.equal(drained.length, 2, "pool drained even on failure");
});
