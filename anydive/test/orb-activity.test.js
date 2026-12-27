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
  const command = { hidden: true };
  const field = { value: "继续这条草稿", blur: () => blurred++ };
  const sent = [];
  let blurred = 0;
  const ctx = {
    $: (id) =>
      ({ immersiveOrb: orb, orbCommand: command, orbPrompt: field })[id],
    immersive: true,
    orbVoicePending: false,
    orbVoiceMeter: { setActive() {} },
    document: { activeElement: null },
    anydive: { send: (...args) => sent.push(args) },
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
  return { orb, command, field, ctx, sent, render, blurred: () => blurred };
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
      assert.match(orb.title, /^Working · Live voice is (on|off)/);
      render({ waiting: true });
      assert.equal(orb.dataset.working, "false");
      assert.match(orb.title, /^Waiting for reply · Live voice is (on|off)/);
      render({ waiting: false });
      assert.equal(orb.dataset.working, "true");
      render({ busy: false });
      assert.equal(orb.dataset.working, "false");
      assert.equal(orb.attributes["aria-busy"], "false");
      assert.equal(orb.attributes["aria-label"], orb.title);
    }
  }
  render({ voice: false, narrating: false });
  assert.equal(
    orb.title,
    "Live voice is off · Click to turn on · Double-click or Shift+Enter to expand",
  );
  render({ busy: "true" });
  assert.equal(orb.dataset.working, "false");
});

test("orb language and terminal state update without a delayed animation timer", () => {
  const { orb, render } = fixture();
  render({
    busy: true,
    tr: (s) =>
      ({
        Working: "正在处理",
        "Live voice is off · Click to turn on": "实时语音已关 · 单击开启",
        "Double-click or Shift+Enter to expand": "双击或 Shift+Enter 展开",
      })[s] || s,
  });
  assert.equal(
    orb.title,
    "正在处理 · 实时语音已关 · 单击开启 · 双击或 Shift+Enter 展开",
  );
  render({ busy: false, voice: false, narrating: false, waiting: false });
  assert.equal(orb.title, "实时语音已关 · 单击开启 · 双击或 Shift+Enter 展开");
  assert.equal(orb.dataset.working, "false");
});

test("voice rim and composer follow microphone state, preserve drafts and never steal focus", () => {
  const f = fixture();
  f.render({ voice: false });
  assert.equal(f.command.hidden, false);
  assert.equal(f.orb.dataset.voice, "false");
  assert.equal(f.orb.attributes["aria-pressed"], "false");
  f.ctx.document.activeElement = f.field;
  f.render({ voice: true, busy: true });
  assert.equal(f.command.hidden, true);
  assert.equal(f.blurred(), 1);
  assert.equal(f.orb.dataset.voice, "true");
  assert.equal(f.orb.dataset.working, "true", "both rims may coexist");
  assert.equal(f.orb.attributes["aria-pressed"], "true");
  assert.equal(f.field.value, "继续这条草稿");
  assert.deepEqual(f.sent.at(-1), ["orbHitTest"]);
  const count = f.sent.length;
  f.render({ busy: false, waiting: true });
  assert.equal(f.orb.dataset.working, "false");
  assert.equal(f.orb.dataset.voice, "true");
  assert.equal(f.sent.length, count, "no per-partial hit-test IPC flood");
  f.render({ voice: false });
  assert.equal(f.command.hidden, false);
  assert.equal(f.field.value, "继续这条草稿");
  assert.equal(f.blurred(), 1);
  f.render({ immersive: false });
  assert.equal(f.command.hidden, true);
});

test("voice switching has a distinct accessible pending state, not a fake model work state", () => {
  const { orb, render } = fixture();
  render({ orbVoicePending: true });
  assert.equal(orb.dataset.working, "false");
  assert.equal(orb.attributes["aria-disabled"], "true");
  assert.match(orb.title, /^Switching voice input…/u);
  render({ orbVoicePending: false, voice: true });
  assert.equal(orb.attributes["aria-disabled"], "false");
  assert.match(orb.title, /Live voice is on/u);
});

test("measured voice keys and the work rim are independent and click-through", () => {
  const css = fs.readFileSync(require.resolve("../app/style.css"), "utf8");
  const voice = /#orbVoiceMeter \{([^}]+)\}/u.exec(css)[1];
  const work =
    /html\.immersive #immersiveOrb\[data-working="true"\]::after \{([^}]+)\}/u.exec(
      css,
    )[1];
  assert.match(voice, /pointer-events: none/u);
  assert.match(work, /pointer-events: none/u);
  assert.doesNotMatch(css, /orbListening/u, "no fake breathing timer");
  assert.match(css, /#orbVoiceMeter line \{[^}]*stroke-linecap: round/u);
  assert.match(work, /animation: orbWorking/u);
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\) \{\s*html\.immersive #immersiveOrb\[data-working="true"\]::after \{\s*animation: none/u,
  );
});
test("only a visible listening orb samples the audio decoration", () => {
  const f = fixture();
  const active = [];
  f.ctx.orbVoiceMeter.setActive = (value) => active.push(value);
  f.render({ immersive: true, voice: true });
  f.render({ immersive: false });
  f.render({ immersive: true, voice: false });
  f.ctx.document.hidden = true;
  f.render({ voice: true });
  assert.deepEqual(active, [true, false, false, false]);
});
