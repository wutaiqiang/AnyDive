const test = require("node:test");
const assert = require("node:assert/strict");
const { readDoubleClickMs } = require("../app/mac-click-interval");

test("AppKit double-click interval is read as floating seconds, without changing preferences", () => {
  const calls = [];
  const ffi = {
    load(name) {
      calls.push(name);
      return {
        func(signature) {
          return {
            "void *objc_getClass(const char *)": (name) => {
              assert.equal(name, "NSEvent");
              return "class";
            },
            "void *sel_registerName(const char *)": (name) => {
              assert.equal(name, "doubleClickInterval");
              return "selector";
            },
            "double objc_msgSend(void *, void *)": (cls, selector) => {
              assert.equal(cls, "class");
              assert.equal(selector, "selector");
              return 0.8;
            },
          }[signature];
        },
      };
    },
  };
  assert.equal(readDoubleClickMs(ffi), 800);
  assert.equal(calls.length, 2);
});
test("an unavailable AppKit query falls back safely", () => {
  assert.equal(
    readDoubleClickMs({
      load() {
        throw Error("unavailable");
      },
    }),
    500,
  );
});
