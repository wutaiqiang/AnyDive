const test = require("node:test");
const assert = require("node:assert/strict");
const { ScreenWatch } = require("../app/screen-watch");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, timeout = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw Error("Timed out");
    await wait(5);
  }
}

test("screen watcher emits deduplicated task results with history", async (t) => {
  const results = [];
  const calls = [];
  let index = 0;
  const replies = [
    { key: "step one render", value: { title: "step one", progress: 10 } },
    { key: "step one render", value: { title: "step one", progress: 10 } },
    { key: "step two summary", value: { title: "step two", progress: 60 } },
  ];
  const watch = new ScreenWatch({
    grab: async () => "frame",
    analyze: async (image, options) => {
      calls.push({ image, ...options });
      return replies[Math.min(index++, replies.length - 1)];
    },
    interval: 5,
    retry: 10,
    onResult: (value) => results.push(value),
  });
  t.after(() => watch.stop());
  watch.start();
  await until(() => results.length === 2);
  await until(() => watch.snapshot().unchangedCount >= 1);
  assert.deepEqual(results, [
    { title: "step one", progress: 10 },
    { title: "step two", progress: 60 },
  ]);
  assert.equal(calls[0].previous, null);
  assert.deepEqual(calls[0].history, []);
  assert.deepEqual(calls[1].previous, {
    key: "step one render",
    value: { title: "step one", progress: 10 },
  });
  assert.deepEqual(calls[1].history, [
    { key: "step one render", value: { title: "step one", progress: 10 } },
  ]);
  assert.equal(watch.snapshot().resultCount, 2);
});

test("partial updates stream before the final result", async (t) => {
  const events = [];
  const watch = new ScreenWatch({
    grab: async () => "frame",
    analyze: async (image, { onPartial }) => {
      onPartial({ key: "progress 4", value: "40%" });
      onPartial({ key: "progress 4", value: "45%" });
      return { key: "progress 5", value: "50%" };
    },
    interval: 5,
    retry: 10,
    onPartial: (value) => events.push(value),
    onResult: (value) => events.push(value),
  });
  t.after(() => watch.stop());
  watch.start();
  await until(() => events.includes("50%"));
  assert.deepEqual(events, ["40%", "45%", "50%"]);
  assert.ok(watch.snapshot().partialCount >= 2);
});

test("an inactive activity gate pauses calls and onset wakes the watcher", async (t) => {
  let active = false;
  let calls = 0;
  const watch = new ScreenWatch({
    grab: async () => "frame",
    gate: () => active,
    analyze: async () => {
      calls++;
      return { key: "panel " + calls, value: calls };
    },
    interval: 5,
    retry: 10,
    onsetDelay: 5,
  });
  t.after(() => watch.stop());
  watch.start();
  await wait(60);
  assert.equal(calls, 0, "inactive gate must not call the model");
  assert.ok(watch.snapshot().gatedSkips > 0);
  active = true;
  await until(() => calls === 1);
});

test("pause aborts the in-flight request and resume restarts it", async (t) => {
  let aborted = false;
  let calls = 0;
  const results = [];
  const watch = new ScreenWatch({
    grab: async () => "frame",
    analyze: (image, { signal }) => {
      calls++;
      if (calls === 1) return Promise.resolve({ key: "one", value: 1 });
      if (calls === 2)
        return new Promise((resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(Error("aborted"));
            },
            { once: true },
          );
        });
      return Promise.resolve({ key: "two", value: 2 });
    },
    interval: 5,
    retry: 10,
    onResult: (value) => results.push(value),
  });
  t.after(() => watch.stop());
  watch.start();
  await until(() => calls === 2);
  assert.equal(watch.paused, false);
  watch.pause();
  assert.equal(watch.paused, true);
  await until(() => aborted);
  await wait(30);
  assert.equal(calls, 2, "no model calls while paused");
  assert.equal(watch.snapshot().failedCount, 0);
  watch.resume();
  assert.equal(watch.paused, false);
  await until(() => results.length === 2);
  assert.deepEqual(results, [1, 2]);
});

test("failed analysis is reported and retried without stopping the watcher", async (t) => {
  let calls = 0;
  const errors = [];
  const results = [];
  const watch = new ScreenWatch({
    grab: async () => "frame",
    analyze: async () => {
      calls++;
      if (calls === 1) throw Error("model down");
      return { key: "recovered", value: 7 };
    },
    interval: 5,
    retry: 10,
    onError: (error) => errors.push(error.message),
    onResult: (value) => results.push(value),
  });
  t.after(() => watch.stop());
  watch.start();
  await until(() => results.length === 1);
  assert.deepEqual(errors, ["model down"]);
  assert.deepEqual(results, [7]);
  assert.equal(watch.snapshot().failedCount, 1);
});

test("polling gaps adapt to model latency and repeated idle replies", () => {
  const watch = new ScreenWatch({
    grab: async () => null,
    analyze: async () => null,
  });
  watch.latency = 300;
  assert.equal(watch.freshDelay(), 180);
  watch.latency = 2000;
  assert.equal(watch.freshDelay(), 600);
  watch.latency = 800;
  assert.equal(watch.idleDelay(), 520);
  assert.equal(watch.idleDelay(), 650);
  watch.silentStreak = 1;
  assert.equal(watch.silentDelay(), 1000);
  watch.silentStreak = 2;
  assert.equal(watch.silentDelay(), 1600);
});

test("scheduler preemption yields capture without a false Key/translation error", async (t) => {
  let attempts = 0;
  const errors = [],
    results = [];
  const watch = new ScreenWatch({
    interval: 5,
    retry: 10,
    grab: async () => {
      if (++attempts === 1)
        throw new DOMException("Preempted by foreground work.", "AbortError");
      if (attempts === 2)
        throw Object.assign(Error("queue full"), {
          code: "HARNESS_QUEUE_FULL",
        });
      return "fresh frame";
    },
    analyze: async () => ({ key: "line", value: "字幕" }),
    onError: (error) => errors.push(error),
    onResult: (value) => results.push(value),
  });
  t.after(() => watch.stop());
  watch.start();
  await until(() => results.length > 0);
  assert.equal(watch.snapshot().failedCount, 0);
  assert.equal(watch.snapshot().yieldedCount, 2);
  assert.deepEqual(errors, []);
});

test("pause during capture fences the old frame even after immediate resume", async (t) => {
  let release,
    grabbing = false;
  const analyzed = [],
    results = [];
  const watch = new ScreenWatch({
    grab: () => {
      grabbing = true;
      return new Promise((r) => {
        release = r;
      });
    },
    analyze: async (image) => {
      analyzed.push(image);
      return { key: image, value: image };
    },
    onResult: (v) => results.push(v),
  });
  t.after(() => watch.stop());
  watch.running = true;
  const pending = watch.tick(new AbortController().signal);
  await until(() => grabbing);
  watch.pause();
  watch.resume();
  await pending;
  release("pre-pause frame");
  await wait(0);
  assert.deepEqual(analyzed, []);
  assert.deepEqual(results, []);
  watch.grab = async () => "fresh frame";
  await watch.tick(new AbortController().signal);
  assert.deepEqual(results, ["fresh frame"]);
});

test("uncooperative analysis cannot block resume or publish old partial/final", async (t) => {
  const trace = require("../app/interaction-trace");
  let release,
    partial,
    analyzing = false;
  const results = [],
    origins = [];
  const watch = new ScreenWatch({
    grab: async () => "frame",
    analyze: (_image, options) => {
      analyzing = true;
      partial = options.onPartial;
      return new Promise((r) => {
        release = r;
      });
    },
    onPartial: (v) => {
      results.push(v);
      origins.push(trace.current());
    },
    onResult: (v) => {
      results.push(v);
      origins.push(trace.current());
    },
  });
  t.after(() => watch.stop());
  watch.running = true;
  const pending = trace.run(trace.create("voice"), () =>
    watch.tick(new AbortController().signal),
  );
  await until(() => analyzing);
  partial({ key: "before", value: "before" });
  watch.pause();
  watch.resume();
  await pending;
  partial({ key: "late", value: "late" });
  release({ key: "late", value: "late" });
  await wait(0);
  watch.analyze = async () => ({ key: "new", value: "new" });
  await watch.tick(new AbortController().signal);
  partial({ key: "latest-late", value: "latest-late" });
  assert.deepEqual(results, ["before", "new"]);
  assert(origins.every((v) => v.interactionSource === "screen"));
  assert.notEqual(origins[0].interactionId, origins[1].interactionId);
  assert.equal(watch.snapshot().resultCount, 1);
});

test("completed analysis cannot emit detached late partials into a later sample", async (t) => {
  const trace = require("../app/interaction-trace");
  let partial;
  const seen = [];
  const watch = new ScreenWatch({
    grab: async () => "frame",
    analyze: async (_image, options) => {
      partial = options.onPartial;
      return { key: "finished", value: "finished" };
    },
    onPartial: (v) => seen.push(v),
    onResult: (v) => seen.push(v),
  });
  watch.running = true;
  t.after(() => watch.stop());
  await watch.tick(new AbortController().signal);
  trace.run(trace.create("text"), () =>
    partial({ key: "late", value: "late" }),
  );
  assert.deepEqual(seen, ["finished"]);
});
