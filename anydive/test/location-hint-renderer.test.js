const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function fixture() {
  const node = () => ({
    children: [],
    attributes: {},
    hidden: false,
    setAttribute(key, value) {
      this.attributes[key] = String(value);
    },
    append(...items) {
      this.children.push(...items);
    },
    replaceChildren() {
      this.children = [];
    },
  });
  const elements = {
    callLocation: node(),
    callLocationImage: node(),
    callLocationLabel: node(),
  };
  const context = vm.createContext({
    $: (id) => elements[id],
    callOn: true,
    cameraOn: true,
    tr: (text) => text,
    window: { AnyDiveVisualHint: require("../app/visual-hint") },
    document: { createElementNS: () => node() },
    setTimeout,
    clearTimeout,
  });
  const code = fs.readFileSync(require.resolve("../app/bar"), "utf8");
  const start = code.indexOf("let locationHintTimer = 0,");
  const end = code.indexOf("\nWindowDrag.bind(", start);
  assert(start >= 0 && end > start);
  vm.runInContext(code.slice(start, end), context);
  const hint = (revision) => ({
    revision,
    width: 640,
    height: 480,
    image: "data:image/png;base64,AA==",
    box: [100, 200, 80, 60],
  });
  return {
    elements,
    hint,
    show: (value) => {
      context.value = value;
      vm.runInContext("showLocationHint(value)", context);
    },
  };
}
test("late, duplicate or invalid video hints neither clear nor extend the current animated circle", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.show(f.hint(3));
  const outline = f.elements.callLocationImage.children[1];
  assert(outline);
  t.mock.timers.tick(1000);
  f.show(f.hint(2));
  f.show(f.hint(3));
  f.show({ ...f.hint(4), shape: "unknown" });
  assert.equal(f.elements.callLocationImage.children[1], outline);
  assert.equal(f.elements.callLocation.hidden, false);
  t.mock.timers.tick(3999);
  assert.equal(f.elements.callLocation.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(f.elements.callLocation.hidden, true);
  f.show(f.hint(3));
  assert.equal(f.elements.callLocation.hidden, true);
  f.show({ ...f.hint(4), shape: "box" });
  assert.equal(f.elements.callLocation.hidden, false);
  f.show(null);
  assert.equal(f.elements.callLocationImage.children.length, 0);
  t.mock.timers.tick(5000);
});
