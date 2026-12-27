const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { geometry, contains, bind } = require("../app/orb-composer");
const { BarBounds } = require("../app/bar-bounds");

test("1.5x orb and compact input share native hit regions; corners and gap remain click-through", () => {
  assert.equal(geometry.diameter, 40 * 1.5);
  assert.equal(geometry.width, 208);
  assert.equal(geometry.width - 2 * geometry.inset, 184);
  for (const width of [geometry.width, 180]) {
    assert(contains(width / 2, 42, width));
    assert(contains(width / 2 + 29, 42, width));
    assert(!contains(width / 2 + 31, 42, width));
    assert(contains(20, 90, width));
    assert(!contains(20, 90, width, false), "hidden field is click-through");
    assert(contains(width / 2, 42, width, false), "voice orb stays clickable");
    for (const p of [
      [0, 0],
      [5, 90],
      [20, 75],
      [width / 2, 77],
      [width / 2, 120],
    ])
      assert(!contains(...p, width));
  }
  const area = { x: -1000, y: -800, width: 180, height: 300 };
  const bounds = new BarBounds().place(area, null, 999, false, "orb");
  assert.equal(bounds.width, 180);
  assert.equal(bounds.height, 124);
  assert(bounds.x >= area.x && bounds.y >= area.y);
});
function element() {
  const events = {};
  return {
    value: "",
    addEventListener: (k, fn) => (events[k] = fn),
    emit(k, data = {}) {
      const event = {
        preventDefault() {
          this.prevented = true;
        },
        ...data,
      };
      events[k]?.(event);
      return event;
    },
  };
}
test("orb draft shares the command pipeline and Chinese composition never sends a partial command", () => {
  const form = element(),
    field = element(),
    expanded = element(),
    sent = [];
  bind({
    form,
    field,
    expanded,
    refresh() {},
    submit(value) {
      if (!value.trim()) return false;
      sent.push(value);
      expanded.value = "";
      return true;
    },
  });
  field.value = "写新年快乐";
  field.emit("input");
  assert.equal(expanded.value, field.value);
  field.emit("compositionstart");
  assert(field.emit("keydown", { key: "Enter" }).prevented);
  form.emit("submit");
  assert.equal(sent.length, 0);
  field.emit("compositionend");
  assert(field.emit("keydown", { key: "Enter", keyCode: 229 }).prevented);
  form.emit("submit");
  assert.deepEqual(sent, ["写新年快乐"]);
  assert.equal(field.value, "");
  form.emit("submit");
  assert.equal(sent.length, 1, "empty submit does not toggle the microphone");
  expanded.value = "继续";
  expanded.emit("input");
  assert.equal(field.value, "继续");
});

test("only an explicit click on the visible orb field takes native focus, without expanding", () => {
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf('ipcMain.on("orb-edit-focus"');
  const end = source.indexOf('ipcMain.on("resize"', start);
  const calls = [];
  let handler;
  const contents = {
    mainFrame: {},
    isFocused: () => false,
    focus: () => calls.push("web-focus"),
  };
  const ctx = {
    mac: true,
    showingSettings: false,
    presentation: { immersive: true },
    rememberFrontmost: () => calls.push("remember"),
    bar: {
      webContents: contents,
      isDestroyed: () => false,
      isVisible: () => true,
      isFocused: () => false,
      focus: () => calls.push("native-focus"),
      show: assert.fail,
    },
    ipcMain: { on: (_name, fn) => (handler = fn) },
  };
  vm.runInNewContext(source.slice(start, end), ctx);
  handler({ sender: contents, senderFrame: {} });
  assert.equal(calls.length, 0);
  handler({ sender: contents, senderFrame: contents.mainFrame });
  assert.deepEqual(calls, ["remember", "native-focus", "web-focus"]);
  calls.length = 0;
  ctx.presentation.immersive = false;
  handler({ sender: contents, senderFrame: contents.mainFrame });
  assert.equal(calls.length, 0);
  const preload = fs.readFileSync(require.resolve("../app/preload"), "utf8");
  assert.match(preload, /e\.isTrusted[\s\S]+#orbPrompt/);
  assert(
    !preload.slice(preload.indexOf("send: (name")).includes('"orb-edit-focus"'),
  );
});
