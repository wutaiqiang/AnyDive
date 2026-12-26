const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { BarBounds } = require("../app/bar-bounds");

function fixture(settings = false, measured = false) {
  const source = fs.readFileSync(path.join(__dirname, "../app/bar.js"), "utf8");
  const start = source.indexOf('const panel = document.querySelector("main");');
  const end = source.indexOf("const voicePlayback =", start);
  assert(start >= 0 && end > start);
  const panel = {
    offsetHeight: 30,
    scrollHeight: 1200,
    children: [{ id: "callPanel" }, { id: "settings" }],
    dataset: { mode: "mac" },
  };
  const observed = [];
  const requests = [];
  const context = vm.createContext({
    immersive: false,
    OrbComposer: require("../app/orb-composer"),
    document: { querySelector: () => panel },
    $: (id) =>
      id === "command" && measured
        ? {
            getBoundingClientRect: () => ({ width: 850 }),
            children: [
              { id: "entry" },
              { id: "gear", getBoundingClientRect: () => ({ width: 32 }) },
            ],
          }
        : { hidden: !settings },
    getComputedStyle: () => ({
      marginTop: "12px",
      marginBottom: "20px",
      borderTopWidth: "1px",
      borderBottomWidth: "1px",
    }),
    anydive: { send: (...args) => requests.push(args) },
    ResizeObserver: class {
      observe(element) {
        observed.push(element);
      }
    },
  });
  vm.runInContext(source.slice(start, end), context);
  return {
    panel,
    observed,
    requests,
    resize: () => vm.runInContext("resizeBar()", context),
    run: (code) => vm.runInContext(code, context),
  };
}

test("settings request intrinsic content height, not the clipped viewport", () => {
  const f = fixture(true);
  f.resize();
  assert.deepEqual(JSON.parse(JSON.stringify(f.requests[0])), [
    "resize",
    1234,
    true,
    "mac",
    null,
    { min: 420, preferred: 0 },
  ]);
  f.panel.offsetHeight = 638;
  f.resize();
  assert.equal(f.requests.length, 1, "unchanged sizing is deduplicated");
});

test("compact bar sizing still follows the rendered height", () => {
  const f = fixture();
  f.resize();
  assert.deepEqual(JSON.parse(JSON.stringify(f.requests[0])), [
    "resize",
    62,
    false,
    "mac",
    null,
    { min: 0, preferred: 0 },
  ]);
});

test("observe child changes even when the outer scrollport is capped", () => {
  const f = fixture(true);
  assert.deepEqual(f.observed, [f.panel, ...f.panel.children]);
  f.panel.scrollHeight = 1550;
  f.resize();
  assert.equal(f.requests[0][1], 1584);
});

test("native sizing still clamps wanted content to the work area", () => {
  const f = fixture(true);
  f.resize();
  const area = { x: -1200, y: 20, width: 350, height: 450 };
  assert.deepEqual(
    new BarBounds().place(area, null, f.requests[0][1], true),
    area,
  );
});

test("changing settings tabs resets the actual scroll owner", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../app/setup.js"),
    "utf8",
  );
  const start = source.indexOf("function tabs(name) {");
  const end = source.indexOf(
    '\nfor (const tab of ["Connection", "Permissions", "Options"])',
    start,
  );
  assert(start >= 0 && end > start);
  const elements = new Map();
  const panel = { scrollTop: 900 };
  const context = vm.createContext({
    panel,
    $: (id) => {
      if (!elements.has(id)) elements.set(id, { setAttribute() {} });
      return elements.get(id);
    },
    stopVoiceprintCapture() {},
    pilotAccountsUI: { localKeys() {} },
    warning() {},
    buttons() {},
    refreshPermissions() {},
    showControlHistory() {},
  });
  vm.runInContext(source.slice(start, end), context);
  vm.runInContext('tabs("Permissions")', context);
  assert.equal(panel.scrollTop, 0);
  assert.equal(elements.get("permissionPage").hidden, false);
  assert.equal(elements.get("connectionPage").hidden, true);
});

test("intrinsic toolbar width ignores the current scrollport and can shrink repeatedly", () => {
  const f = fixture(false, true);
  for (const width of [480, 700, 900, 700, 480]) {
    f.panel.scrollWidth = width;
    f.panel.offsetWidth = width + 2;
    f.panel.clientWidth = width;
    f.resize();
    assert.equal(f.requests.at(-1)[5].min, 154);
  }
});
test("manual heights override content measurement and are isolated per mode", () => {
  const f = fixture();
  f.run("barHeight = 310; callHeight = 450; settingsHeight = 600");
  f.resize();
  assert.equal(f.requests.at(-1)[1], 310);
  assert.equal(f.requests.at(-1)[5].manualHeight, true);
  assert.equal(f.panel.dataset.userHeight, "true");
  f.panel.dataset.callWidth = "478";
  f.resize();
  assert.equal(f.requests.at(-1)[1], 450);
  f.run("immersive = true");
  f.resize();
  assert.equal(f.requests.at(-1)[1], 124);
  assert.equal(f.requests.at(-1)[5].manualHeight, undefined);
  assert.equal(f.panel.dataset.userHeight, "");
});
