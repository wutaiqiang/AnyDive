const test = require("node:test");
const assert = require("node:assert/strict");
const { template, follow, Overlay } = require("../app/live-camera-hint");
const marker = require("../app/visual-hint");
const width = 160,
  height = 90,
  box = [300, 200, 250, 400];
function noise(seed = 5) {
  const a = new Uint8Array(width * height);
  for (let i = 0; i < a.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    a[i] = 30 + (seed % 180);
  }
  return a;
}
function moved(a, dx, dy, brightness = 0) {
  const b = noise(91);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height)
        b[(y + dy) * width + x + dx] = Math.min(
          255,
          a[y * width + x] + brightness,
        );
  return b;
}
test("short live marker follows translated texture with lighting change but retires occlusion/large motion", () => {
  const a = noise(),
    ref = template(a, width, height, box);
  const first = follow(ref, moved(a, 8, 4, 10));
  assert(first);
  assert.equal(first.dx, 8);
  assert.equal(first.dy, 4);
  const next = follow(ref, moved(a, 12, 6, 5), first);
  assert(next);
  assert.equal(next.dx, 12);
  assert.equal(next.dy, 6);
  assert.equal(follow(ref, noise(8), next), null);
  assert.equal(follow(ref, moved(a, 38, 0), next), null);
  assert.equal(
    template(new Uint8Array(width * height).fill(80), width, height, box),
    null,
  );
});
test("repeating patterns cannot lock the marker to an ambiguous neighbouring object", () => {
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      pixels[y * width + x] = (x % 8) * 25 + (y % 8) * 3;
  assert.equal(follow(template(pixels, width, height, box), pixels), null);
});
function fixture() {
  const timers = new Map(),
    images = [],
    reports = [],
    svg = {
      children: [],
      hidden: true,
      attributes: {},
      replaceChildren(...nodes) {
        this.children = nodes;
        this.firstChild = nodes[0];
      },
      setAttribute(k, v) {
        this.attributes[k] = v;
      },
      removeAttribute(k) {
        delete this.attributes[k];
      },
    },
    label = { hidden: true };
  let clock = 0,
    live = noise(),
    drawn;
  const context = {
    drawImage(src) {
      drawn = src;
    },
    getImageData() {
      const a = drawn.pixels || live;
      const rgba = new Uint8Array(a.length * 4);
      for (let i = 0; i < a.length; i++)
        rgba.set([a[i], a[i], a[i], 255], i * 4);
      return { data: rgba };
    },
  };
  const doc = {
    createElement: () => ({ getContext: () => context }),
    createElementNS: (_ns, tag) => ({ tag, style: {}, setAttribute() {} }),
  };
  const overlay = new Overlay({
    document: doc,
    svg,
    label,
    source: () => ({ readyState: 4 }),
    marker,
    report: (value) => reports.push(value),
    clock: () => clock,
    schedule: (fn, ms) => {
      const id = {};
      timers.set(id, { fn, ms });
      return id;
    },
    cancel: (id) => timers.delete(id),
    Image: class {
      constructor() {
        images.push(this);
        this.pixels = noise();
      }
    },
  });
  return {
    overlay,
    svg,
    label,
    timers,
    images,
    reports,
    setTime: (n) => (clock = n),
    setLive: (a) => (live = a),
  };
}
const hint = (revision) => ({
  revision,
  box,
  width: 1280,
  height: 720,
  ttl: 2500,
  image: "data:image/jpeg;base64,YQ==",
});
test("overlay draws only vector outline over continuing video, retires on loss, bounds lifetime", () => {
  const f = fixture();
  f.overlay.show(hint(1));
  f.images[0].onload();
  assert.equal(f.svg.hidden, false);
  assert.equal(f.svg.children.length, 1);
  assert.equal(f.svg.children[0].tag, "ellipse");
  assert(!f.svg.children.some((n) => n.tag === "image"));
  const tick = [...f.timers.values()].find((t) => t.ms === 100);
  f.setLive(noise(43));
  tick.fn();
  assert.equal(f.svg.hidden, true);
  assert.equal(f.label.hidden, true);
  f.overlay.show(hint(2));
  f.setLive(noise());
  f.images[1].onload();
  const expiry = [...f.timers.values()].find((t) => t.ms === 2500);
  expiry.fn();
  assert.equal(f.svg.hidden, true);
});
test("late reference decode, old revision and source reset cannot resurrect old marker", () => {
  const f = fixture();
  f.overlay.show(hint(3));
  const late = f.images[0].onload;
  f.overlay.show(hint(4));
  f.images[1].onload();
  const current = f.svg.children[0];
  late();
  assert.equal(f.svg.children[0], current);
  f.overlay.show(hint(2));
  assert.equal(f.svg.children[0], current);
  f.overlay.clear();
  f.overlay.show(hint(5));
  const load = f.images[2].onload;
  f.overlay.clear();
  load();
  assert.equal(f.svg.hidden, true);
});

test("PiP hidden attribute is removed only after a verified live match and a receipt identifies the marker", () => {
  const f = fixture();
  f.svg.setAttribute("hidden", "");
  f.overlay.show({ ...hint(6), markerId: 19 });
  assert.equal(f.reports.length, 0);
  f.images[0].onload();
  assert(!Object.hasOwn(f.svg.attributes, "hidden"));
  assert.equal(f.reports[0].state, "rendered");
  assert.equal(f.reports[0].markerId, 19);
  f.setLive(noise(29));
  const tick = [...f.timers.values()].find((t) => t.ms === 100);
  tick.fn();
  assert(f.svg.hidden, "never freeze a guessed stale outline");
  assert.equal(f.reports.length, 1, "one lost video sample is recoverable");
  f.setLive(noise());
  tick.fn();
  assert(!f.svg.hidden);
  f.setLive(noise(29));
  tick.fn();
  tick.fn();
  tick.fn();
  assert.equal(f.reports.at(-1).reason, "tracking-lost");
  assert(Object.hasOwn(f.svg.attributes, "hidden"));
});

test("untrackable texture reports a failure instead of silently claiming a drawn circle", () => {
  const f = fixture();
  f.overlay.show({ ...hint(7), markerId: 20 });
  f.images[0].pixels = new Uint8Array(width * height).fill(80);
  f.images[0].onload();
  assert.equal(f.reports.at(-1).reason, "low-texture");
  assert(!f.reports.some((row) => row.state === "rendered"));
});

test("a new marker within the same intent may replace its predecessor, but duplicate packets never extend its lifetime", () => {
  const f = fixture();
  f.overlay.show({ ...hint(7), markerId: 20 });
  f.images[0].onload();
  f.overlay.show({ ...hint(7), markerId: 21 });
  assert.equal(f.images.length, 2);
  f.images[1].onload();
  const node = f.svg.firstChild;
  f.overlay.show({ ...hint(7), markerId: 20 });
  f.overlay.show({ ...hint(7), markerId: 21 });
  f.overlay.show({ ...hint(6), markerId: 22 });
  assert.equal(f.svg.firstChild, node);
  assert.equal(f.images.length, 2);
});

test("small lettering retains more pixels without reducing the normalized search radius", () => {
  const f = fixture();
  f.overlay.show({ ...hint(10), box: [382, 520, 42, 92] });
  assert(f.overlay.canvas.width > 160);
  assert(f.overlay.canvas.width <= 320);
  assert(f.overlay.canvas.height <= 320);
  const w = 320,
    h = 180,
    pixels = new Uint8Array(w * h);
  let seed = 51;
  for (let i = 0; i < pixels.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    pixels[i] = 20 + (seed % 180);
  }
  const shifted = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w - 36; x++)
      shifted[y * w + x + 36] = pixels[y * w + x];
  const match = follow(template(pixels, w, h, [382, 520, 42, 92]), shifted);
  assert(match);
  assert.equal(match.dx, 36);
});
