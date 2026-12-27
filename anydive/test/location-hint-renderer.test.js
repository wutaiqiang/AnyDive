const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function fixture() {
  const node = () => ({
    children: [],
    attributes: {},
    style: {},
    hidden: false,
    setAttribute(key, value) {
      this.attributes[key] = String(value);
    },
    append(...items) {
      this.children.push(...items);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
      this.firstChild = nodes[0];
    },
  });
  const elements = {
    cameraVideo: { readyState: 4 },
    callLocation: node(),
    callLocationImage: node(),
    callLocationLabel: node(),
  };
  let seed = 5;
  const rgba = new Uint8Array(160 * 120 * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = 30 + (seed % 180);
    rgba.set([v, v, v, 255], i);
  }
  const canvasContext = {
    drawImage() {},
    getImageData: () => ({ data: rgba }),
  };
  const Image = class {
    set src(_) {
      this.onload();
    }
  };
  const context = vm.createContext({
    $: (id) => elements[id],
    callOn: true,
    cameraOn: true,
    tr: (text) => text,
    window: { AnyDiveVisualHint: require("../app/visual-hint") },
    AnyDiveLiveCameraHint: {
      Overlay: class extends require("../app/live-camera-hint").Overlay {
        constructor(options) {
          super({
            ...options,
            Image,
            schedule: setTimeout,
            cancel: clearTimeout,
          });
        }
      },
    },
    document: {
      createElementNS: () => node(),
      createElement: () => ({ getContext: () => canvasContext }),
    },
    setTimeout,
    clearTimeout,
  });
  const code = fs.readFileSync(require.resolve("../app/bar"), "utf8");
  const start = code.indexOf("let liveLocationHint;");
  const end = code.indexOf("\nasync function toggleOrbVoice()", start);
  assert(start >= 0 && end > start);
  vm.runInContext(code.slice(start, end), context);
  const hint = (revision) => ({
    revision,
    width: 640,
    height: 480,
    image: "data:image/png;base64,AA==",
    box: [300, 200, 250, 400],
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
  assert(f.elements.callLocationImage.children[0]);
  t.mock.timers.tick(1000);
  const outline = f.elements.callLocationImage.children[0];
  f.show(f.hint(2));
  f.show(f.hint(3));
  f.show({ ...f.hint(4), shape: "unknown" });
  assert.equal(f.elements.callLocationImage.children[0], outline);
  assert.equal(f.elements.callLocationImage.hidden, false);
  t.mock.timers.tick(1499);
  assert.equal(f.elements.callLocationImage.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(f.elements.callLocationImage.hidden, true);
  f.show(f.hint(3));
  assert.equal(f.elements.callLocationImage.hidden, true);
  f.show({ ...f.hint(4), shape: "box" });
  assert.equal(f.elements.callLocationImage.hidden, false);
  f.show(null);
  assert.equal(f.elements.callLocationImage.children.length, 0);
  t.mock.timers.tick(5000);
});
