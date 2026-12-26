const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  vm = require("node:vm");
test("manual collapse uses a dedicated button, without pointer capture or window dragging", () => {
  const code = fs.readFileSync(require.resolve("../app/bar"), "utf8");
  const start = code.indexOf('$("panelCollapse").onclick =');
  const end = code.indexOf('WindowDrag.bind($("windowHandle")', start);
  assert(start > 0 && end > start);
  const element = {},
    states = [];
  vm.runInNewContext(code.slice(start, end), {
    $: () => element,
    setImmersive: (v) => states.push(v),
  });
  element.onclick({ detail: 0 });
  element.onclick({ detail: 1 });
  assert.deepEqual(states, [true, true]);
  assert.equal(element.onpointerdown, undefined);
});
