const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ScreenSemantic } = require("../app/harness/screen-semantic");

test("a capture fence yields the resident eye briefly, not as a failed reader with retry backoff", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let grabs = 0,
    errors = 0;
  const semantic = new ScreenSemantic({
    onset: 10,
    retry: 3000,
    grab: async () => {
      if (++grabs === 1)
        throw new DOMException("Capture fence advanced.", "AbortError");
      return { image: "fresh screen" };
    },
    onError: () => errors++,
  });
  semantic.running = true;
  const controller = new AbortController();
  const loop = semantic.loop(controller.signal);
  t.after(async () => {
    controller.abort();
    await loop;
  });
  t.mock.timers.tick(10);
  await new Promise(setImmediate);
  assert.equal(semantic.stats.failed, 0);
  assert.equal(errors, 0);
  t.mock.timers.tick(10);
  await new Promise(setImmediate);
  assert.equal(grabs, 2, "the eye resumes without the 3-second error backoff");
});

test("a genuine capture error still backs off rather than spinning", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let grabs = 0,
    errors = 0;
  const semantic = new ScreenSemantic({
    onset: 10,
    retry: 3000,
    grab: async () => {
      grabs++;
      throw Error("Screen unavailable");
    },
    onError: () => errors++,
  });
  semantic.running = true;
  const controller = new AbortController();
  const loop = semantic.loop(controller.signal);
  t.after(async () => {
    controller.abort();
    await loop;
  });
  t.mock.timers.tick(10);
  await new Promise(setImmediate);
  assert.equal(semantic.stats.failed, 1);
  assert.equal(errors, 1);
  t.mock.timers.tick(2999);
  await new Promise(setImmediate);
  assert.equal(grabs, 1);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(grabs, 2);
});

test("resident screen semantics skip unchanged frames and replace on change", async () => {
  let image = "screen-a",
    scans = 0,
    analyzed = 0,
    now = 100;
  const semantic = new ScreenSemantic({
    grab: async () => ({ image, description: { app: "Safari" } }),
    analyze: async () => {
      analyzed++;
      return {
        controls: [["button", "发送", 500, 900]],
        summary: "button: 发送 @500,900",
      };
    },
    clock: () => now,
  });
  const first = await semantic.refresh();
  assert.equal(first.app, "Safari");
  assert.deepEqual(first.controls[0], ["button", "发送", 500, 900]);
  assert.equal(semantic.stats.scans, 1);
  now = 200;
  await semantic.refresh();
  assert.equal(semantic.stats.scans, 1);
  assert.equal(semantic.stats.unchanged, 1);
  assert.equal(analyzed, 1);
  image = "screen-b";
  now = 300;
  const next = await semantic.refresh();
  assert.notEqual(next.hash, first.hash);
  assert.equal(semantic.stats.scans, 2);
  assert.equal(analyzed, 2);
  assert.equal(semantic.stats.lastAt, 300);
});

test("resident screen semantic loop stops with its controller", async () => {
  let updates = 0;
  const semantic = new ScreenSemantic({
    grab: async () => ({ image: "same" }),
    analyze: async () => ({ summary: "one" }),
    interval: 1,
    onset: 0,
    onUpdate: () => updates++,
  });
  semantic.start();
  for (let i = 0; i < 40 && !updates; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(updates, 1);
  assert.equal(semantic.running, true);
  semantic.stop();
  assert.equal(semantic.running, false);
});

test("semantic frames are reusable without capture or rejuvenating their age", async () => {
  let now = 100,
    grabs = 0;
  const semantic = new ScreenSemantic({
    clock: () => now,
    grab: async () => {
      grabs++;
      return {
        image: "screen",
        frame: { images: ["screen"], meta: { frameTime: 50 } },
      };
    },
  });
  await semantic.refresh();
  const sample = semantic.latestFrame();
  assert.equal(sample.sequence, 1);
  assert.equal(sample.at, 50);
  now = 2000;
  assert.equal(semantic.latestFrame(), sample);
  assert.equal(grabs, 1);
  now = 2600;
  assert.equal(semantic.latestFrame(), null);
  semantic.stop();
  assert.equal(semantic.latestFrame(), null);
});

test("pausing semantic analysis releases the lane and rejects late writes", async () => {
  const late = Promise.withResolvers(),
    started = Promise.withResolvers();
  let updated = 0;
  const semantic = new ScreenSemantic({
    grab: async () => ({ image: "same", frame: { images: ["same"] } }),
    analyze: () => {
      started.resolve();
      return late.promise;
    },
    onUpdate: () => updated++,
  });
  const first = semantic.refresh();
  await started.promise;
  semantic.pause();
  assert.equal(await first, null);
  assert.equal(semantic.latestFrame(), null);
  semantic.resume();
  semantic.analyze = async () => ({ summary: "new" });
  const fresh = await semantic.refresh();
  assert.equal(fresh.summary, "new");
  late.resolve({ summary: "obsolete" });
  await new Promise(setImmediate);
  assert.equal(semantic.current.summary, "new");
  assert.equal(updated, 1);
});

test("stopping a semantic capture ignores a noncooperative late frame", async () => {
  const late = Promise.withResolvers(),
    started = Promise.withResolvers();
  const semantic = new ScreenSemantic({
    grab: () => {
      started.resolve();
      return late.promise;
    },
  });
  const pending = semantic.refresh();
  await started.promise;
  semantic.stop();
  assert.equal(await pending, null);
  late.resolve({ image: "old", frame: { images: ["old"] } });
  await new Promise(setImmediate);
  assert.equal(semantic.current, null);
  assert.equal(semantic.latestFrame(), null);
});

test("frame fans out to semantic VLM before slow OCR finishes", async () => {
  const blocked = Promise.withResolvers();
  const samples = [];
  const semantic = new ScreenSemantic({
    grab: async () => ({
      image: "frame",
      frame: { images: ["frame"], meta: { frameTime: 123 } },
    }),
    analyze: () => blocked.promise,
    onSample: (sample) => samples.push(sample),
  });
  const refreshed = semantic.refresh();
  await new Promise(setImmediate);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].sample.at, 123);
  assert.equal(semantic.busy, true);
  blocked.resolve({ summary: "OCR finished" });
  await refreshed;
  semantic.stop();
});

test("resident sampling continues while local OCR is blocked; stop prevents late cache writes", async () => {
  const blocked = Promise.withResolvers();
  let captures = 0;
  const frames = [];
  const signals = [];
  const semantic = new ScreenSemantic({
    grab: async () => ({ image: "screen-" + ++captures }),
    analyze: (_, __, { signal }) => {
      signals.push(signal);
      return blocked.promise;
    },
    onSample: ({ image }) => frames.push(image),
  });
  await semantic.refresh(undefined, { waitAnalysis: false });
  await semantic.refresh(undefined, { waitAnalysis: false });
  assert.deepEqual(frames, ["screen-1", "screen-2"]);
  assert.equal(signals[0].aborted, true);
  semantic.stop();
  assert.equal(signals[1].aborted, true);
  blocked.resolve({ summary: "too late" });
  await new Promise(setImmediate);
  assert.equal(semantic.current.analyzed, false);
});
