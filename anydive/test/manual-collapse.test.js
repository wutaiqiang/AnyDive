const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  vm = require("node:vm");
const WindowDrag = require("../app/window-drag");
test("production logo binding supports manual collapse and keyboard use without collapsing on drag", () => {
  const code = fs.readFileSync(require.resolve("../app/bar"), "utf8");
  const start = code.indexOf('WindowDrag.bind(\n  $("panelCollapse")');
  const end = code.indexOf('WindowDrag.bind($("windowHandle")', start);
  assert(start > 0 && end > start);
  const element = { setPointerCapture() {} },
    requests = [],
    states = [];
  vm.runInNewContext(code.slice(start, end), {
    WindowDrag,
    $: () => element,
    anydive: { send: (...args) => requests.push(args) },
    setImmersive: (v) => states.push(v),
  });
  element.onclick({ detail: 0 });
  assert.deepEqual(states, [true]);
  const down = {
    pointerId: 1,
    button: 0,
    screenX: 10,
    screenY: 20,
    preventDefault() {},
  };
  element.onpointerdown(down);
  element.onpointermove({ ...down, screenX: 30 });
  element.onpointerup({ ...down, type: "pointerup", screenX: 30 });
  element.onclick({ detail: 1 });
  assert.deepEqual(states, [true]);
  assert.deepEqual(
    requests.map((r) => r[1]),
    ["start", "move", "end"],
  );
});
