const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { setImmediate: tick } = require("node:timers/promises");
const { resolution, prepare, detector } = require("../app/observation-image");
const { VisualPerception } = require("../app/harness/visual-perception");

function images(width, height) {
  const calls = [];
  return {
    calls,
    nativeImage: {
      createFromDataURL(url) {
        calls.push(["decode", url]);
        return {
          isEmpty: () => false,
          getSize: () => ({ width, height }),
          resize(size) {
            calls.push(["resize", size]);
            return {
              toJPEG(quality) {
                calls.push(["jpeg", quality]);
                return Buffer.from(`${size.width}x${size.height}`);
              },
            };
          },
        };
      },
    },
  };
}

test("background resolution has bounded presets and defaults to automatic scaling", () => {
  for (const value of [undefined, null, "640", 1, -1, NaN, Infinity, {}])
    assert.equal(resolution(value), "auto");
  for (const value of ["auto", 640, 960, 1440])
    assert.equal(resolution(value), value);
});

test("thumbnail keeps aspect ratio, capture lineage and normalized display coordinates", () => {
  const f = images(1440, 900);
  const frame = Object.freeze({
    url: "original-screen",
    at: 123,
    wallTime: 456,
    sequence: 7,
    hash: "original-hash",
    sourceKey: "display:2",
    meta: Object.freeze({
      displayBounds: Object.freeze({
        x: -1440,
        y: 0,
        width: 1440,
        height: 900,
      }),
      coordinate_system: "normalized_1000",
      cursor: Object.freeze([720, 300]),
    }),
  });
  const input = prepare(f.nativeImage, frame, 960);
  assert.notEqual(input.url, frame.url);
  assert.equal(frame.url, "original-screen");
  assert.equal(frame.meta.observationImage, undefined);
  assert.equal(input.meta.displayBounds, frame.meta.displayBounds);
  assert.deepEqual(input.meta.cursor, [720, 300]);
  assert.equal(input.meta.coordinate_system, "normalized_1000");
  for (const key of ["at", "wallTime", "sequence", "hash", "sourceKey"])
    assert.equal(input[key], frame[key]);
  assert.deepEqual(input.meta.observationImage, {
    width: 960,
    height: 600,
    sourceWidth: 1440,
    sourceHeight: 900,
    maxEdge: 960,
    fullFrame: true,
  });
  assert.deepEqual(f.calls[1], [
    "resize",
    { width: 960, height: 600, quality: "good" },
  ]);
});

test("portrait and tiny frames fit without stretching or upscaling", () => {
  const portrait = images(1080, 1920);
  const result = prepare(portrait.nativeImage, { url: "portrait" }, 640);
  assert.equal(result.meta.observationImage.width, 360);
  assert.equal(result.meta.observationImage.height, 640);
  const tiny = images(320, 180);
  const unchanged = prepare(tiny.nativeImage, { url: "tiny" });
  assert.equal(unchanged.url, "tiny");
  assert.equal(unchanged.meta.observationImage.width, 320);
  assert.equal(tiny.calls.length, 1, "no extra encode below the size limit");
});

test("auto uses logical screen bounds once, caps pixels and never enlarges a small source", () => {
  for (const [width, height, bounds, expected] of [
    [1440, 900, { width: 1280, height: 800 }, [960, 600]],
    [1440, 900, { width: 1440, height: 900 }, [1080, 675]],
    [1440, 900, { width: 2560, height: 1600 }, [1214, 759]],
    [3440, 1440, { width: 3440, height: 1440 }, [1280, 536]],
    [1280, 720, undefined, [960, 540]],
    [320, 180, undefined, [320, 180]],
  ]) {
    const f = images(width, height);
    const image = prepare(f.nativeImage, {
      url: "frame",
      meta: { displayBounds: bounds, scaleFactor: 2 },
    }).meta.observationImage;
    assert.deepEqual([image.width, image.height], expected);
    assert(
      image.width * image.height <= 923000,
      "rounded output respects the pixel budget",
    );
  }
});

test("invalid images cannot silently fall back to a large original payload", () => {
  assert.throws(
    () => prepare({ createFromDataURL: () => null }, { url: "empty" }),
    /Empty observation/,
  );
  for (const size of [0, NaN, Infinity, 32769, 1.5])
    assert.throws(
      () => prepare(images(size, 720).nativeImage, { url: "invalid" }),
      /dimensions/,
    );
});

test("independent eyes encode only admitted frames, not a backlog or duplicates", async (t) => {
  const f = images(1280, 720);
  const blocked = Promise.withResolvers();
  const requests = [];
  const reports = [];
  let edge = 960;
  const context = (source) => ({ source, key: "task", inputs: [], goals: [] });
  const eye = new VisualPerception({
    clock: () => 1000,
    intervalMs: 0,
    context,
    enabled: () => true,
    sourceKey: () => "source:" + edge,
    route: () => ({ model: "fake" }),
    detect: detector({
      nativeImage: f.nativeImage,
      maxEdge: () => edge,
      report: (row) => reports.push(row),
      observe: async (_, frame, ctx) => {
        requests.push({ frame, source: ctx.source });
        if (ctx.source === "screen") await blocked.promise;
        return { summary: "scene", facts: [], uncertainty: "" };
      },
    }),
  });
  t.after(() => eye.reset());
  const sample = (sequence, url) => ({ sequence, at: 1000, url });
  eye.offer("screen", sample(1, "full-screen"));
  eye.offer("camera", sample(1, "camera-1"));
  await tick();
  assert.equal(requests.length, 2);
  for (let n = 2; n <= 100; n++) eye.offer("screen", sample(n, "screen-" + n));
  eye.offer("camera", sample(2, "camera-1"));
  await tick();
  assert.equal(f.calls.filter(([kind]) => kind === "decode").length, 2);
  assert.equal(eye.lane("screen").pending.sequence, 100);
  assert.equal(eye.read(["camera"]).length, 1);
  blocked.resolve();
  await tick();
  assert.deepEqual(
    requests.map((r) => r.frame.sequence),
    [1, 1, 100],
  );
  assert.equal(reports[0].imageWidth, 960);
  assert.equal(reports[0].imageHeight, 540);
  assert.equal(eye.lane("screen").latest.url, "screen-100");
  edge = 640;
  eye.offer("camera", sample(3, "camera-1"));
  await tick();
  assert.equal(requests.at(-1).frame.meta.observationImage.width, 640);
});

test("cancellation before encoding never calls the model; reporting cannot fail it", async () => {
  const f = images(1280, 720);
  let calls = 0;
  const detect = detector({
    nativeImage: f.nativeImage,
    maxEdge: () => 960,
    observe: () => ++calls,
    report: () => {
      throw Error("diagnostics offline");
    },
  });
  const controller = new AbortController();
  controller.abort();
  assert.throws(
    () => detect({}, { url: "frame" }, { source: "screen" }, controller.signal),
    { name: "AbortError" },
  );
  assert.equal(f.calls.length, 0);
  assert.equal(calls, 0);
  assert.equal(detect({}, { url: "frame" }, { source: "screen" }), 1);
});

function setting() {
  const handlers = new Map();
  const writes = [];
  const ctx = vm.createContext({
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
    checkBarSender: (event) => {
      if (event !== "bar") throw Error("Invalid sender");
    },
    mac: true,
    observationImage: require("../app/observation-image"),
    config: { observationResolution: 1440, speakReplies: true },
    fs: { writeFileSync: (...args) => writes.push(args) },
    configPath: "settings.json",
    perception: { reset: () => writes.push("reset-observers") },
  });
  const main = fs.readFileSync(require.resolve("../app/main"), "utf8");
  vm.runInContext(
    main.slice(
      main.indexOf('ipcMain.handle("observationResolution"'),
      main.indexOf("const previewing ="),
    ),
    ctx,
  );
  return { ctx, writes, save: handlers.get("observationResolution") };
}

test("resolution setting persists securely and resets only observer state", () => {
  const f = setting();
  assert.equal(f.save("bar", 640), 640);
  assert.deepEqual(JSON.parse(f.writes[0][1]), {
    observationResolution: 640,
    speakReplies: true,
  });
  assert.equal(f.writes[0][2].mode, 0o600);
  assert.equal(f.writes[1], "reset-observers");
  assert.equal(f.writes.length, 2);
  for (const value of ["640", null, 0, 720, Infinity])
    assert.throws(() => f.save("bar", value), /Unsupported/);
  assert.throws(() => f.save("foreign", 640), /sender/);
  assert.equal(f.writes.length, 2);
});

test("failed resolution save preserves current config and observation jobs", () => {
  const f = setting();
  f.ctx.fs.writeFileSync = () => {
    throw Error("disk full");
  };
  assert.throws(() => f.save("bar", 640), /disk full/);
  assert.equal(f.ctx.config.observationResolution, 1440);
  assert.equal(f.writes.length, 0);
});

test("resolution selector confirms saves and rolls back errors without touching voice", async () => {
  const source = fs.readFileSync(require.resolve("../app/setup"), "utf8");
  const select = { value: "640" };
  const prefs = { observationResolution: 960 };
  let error;
  const ctx = vm.createContext({
    $: () => select,
    prefs,
    anydive: {
      invoke: async (name, value) => {
        assert.equal(name, "observationResolution");
        assert.equal(typeof value, "number");
        return value;
      },
    },
    warning: (value) => {
      error = value;
    },
    message: (value) => value.message,
  });
  vm.runInContext(
    source.slice(
      source.indexOf('$("observationResolution").onchange'),
      source.indexOf('$("voicePlanMode").onchange'),
    ),
    ctx,
  );
  await select.onchange();
  assert.equal(prefs.observationResolution, 640);
  assert.equal(select.disabled, false);
  select.value = "1440";
  ctx.anydive.invoke = async () => {
    throw Error("disk full");
  };
  await select.onchange();
  assert.equal(select.value, "640");
  assert.equal(select.disabled, false);
  assert.equal(error, "disk full");
});
