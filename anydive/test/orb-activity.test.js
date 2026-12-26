const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function fixture() {
  const source = fs.readFileSync(require.resolve("../app/bar"), "utf8");
  const start = source.indexOf("function showOrbActivity() {");
  const end = source.indexOf("function showPanelPin()", start);
  assert(start >= 0 && end > start);
  const orb = {
    dataset: {},
    attributes: {},
    setAttribute(k, v) {
      this.attributes[k] = v;
    },
  };
  const ctx = {
    $: () => orb,
    busy: false,
    waiting: false,
    narrating: false,
    voice: false,
    tr: (s) => s,
  };
  vm.createContext(ctx);
  vm.runInContext(source.slice(start, end), ctx);
  const render = (state) => {
    Object.assign(ctx, state);
    vm.runInContext("showOrbActivity()", ctx);
  };
  return { orb, render };
}

test("orb work comes from the task lifecycle, never from listening or speaking alone", () => {
  const { orb, render } = fixture();
  for (const voice of [true, false]) {
    for (const narrating of [true, false]) {
      render({ voice, narrating, busy: false });
      assert.equal(orb.dataset.working, "false");
      render({ busy: true });
      assert.equal(orb.dataset.working, "true");
      assert.equal(orb.attributes["aria-busy"], "true");
      assert.equal(orb.title, "Working · Expand AnyDive");
      render({ waiting: true });
      assert.equal(orb.dataset.working, "false");
      assert.equal(orb.title, "Waiting for reply · Expand AnyDive");
      render({ waiting: false });
      assert.equal(orb.dataset.working, "true");
      render({ busy: false });
      assert.equal(orb.dataset.working, "false");
      assert.equal(orb.attributes["aria-busy"], "false");
      assert.equal(orb.attributes["aria-label"], orb.title);
    }
  }
  render({ voice: false, narrating: false });
  assert.equal(orb.title, "Expand AnyDive");
  render({ busy: "true" });
  assert.equal(orb.dataset.working, "false");
});

test("orb language and terminal state update without a delayed animation timer", () => {
  const { orb, render } = fixture();
  render({
    busy: true,
    tr: (s) =>
      ({ Working: "正在处理", "Expand AnyDive": "展开 AnyDive" })[s] || s,
  });
  assert.equal(orb.title, "正在处理 · 展开 AnyDive");
  render({ busy: false, voice: false, narrating: false, waiting: false });
  assert.equal(orb.title, "展开 AnyDive");
  assert.equal(orb.dataset.working, "false");
});
