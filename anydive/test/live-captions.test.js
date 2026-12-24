const test = require("node:test");
const assert = require("node:assert/strict");
const { LiveCaptions } = require("../app/live-captions");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, timeout = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw Error("Timed out");
    await wait(5);
  }
}

const FRAME = "data:image/jpeg;base64,frame";

function harness({
  reads = [],
  read,
  voice,
  interval = 5,
  retry = 10,
  onsetDelay = 5,
} = {}) {
  const captions = [];
  const errors = [];
  const calls = [];
  let index = 0;
  const instance = new LiveCaptions({
    grab: async () => ({ url: FRAME }),
    read:
      read ||
      (async (image, options) => {
        calls.push({ image, ...options });
        const next = reads[Math.min(index++, reads.length - 1)];
        if (next instanceof Error) throw next;
        return typeof next === "function" ? next(options) : next;
      }),
    voice,
    target: "Simplified Chinese",
    onCaption: (caption) => captions.push(caption),
    onError: (error) => errors.push(error),
    interval,
    retry,
    onsetDelay,
  });
  return { instance, captions, errors, calls };
}

test("a model-read subtitle is emitted once and repeat replies are silent", async (t) => {
  const f = harness({
    reads: [
      { source: "hello world", translation: "你好世界" },
      { source: "hello world", translation: "你好世界" },
      { same: true },
      { none: true },
    ],
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.captions.length === 1);
  await until(() => f.instance.snapshot().sameCount >= 1);
  await wait(30);
  assert.deepEqual(f.captions, [
    { source: "hello world", translation: "你好世界" },
  ]);
  const stats = f.instance.snapshot();
  assert.equal(stats.captionCount, 1);
  assert.equal(stats.captionChars, 11);
  assert.ok(stats.scanCount >= 2);
});

test("streamed partials update the caption before the final line arrives", async (t) => {
  const f = harness({
    reads: [
      (options) => {
        options.onPartial({ source: "hello world", translation: "你好" });
        options.onPartial({ source: "hello world", translation: "你好世界" });
        return { source: "hello world", translation: "你好世界" };
      },
    ],
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.captions.length === 3);
  assert.deepEqual(f.captions, [
    { source: "hello world", translation: "你好", partial: true },
    { source: "hello world", translation: "你好世界", partial: true },
    { source: "hello world", translation: "你好世界" },
  ]);
  assert.equal(f.instance.snapshot().partialCount, 2);
});

test("recent subtitles and the previous source are passed to the reader", async (t) => {
  const f = harness({
    reads: [
      { source: "first line", translation: "第一行" },
      { source: "second line", translation: "第二行" },
      { same: true },
    ],
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.captions.length === 2);
  assert.equal(f.calls[0].previousSource, "");
  assert.deepEqual(f.calls[0].context, []);
  assert.equal(f.calls[1].previousSource, "first line");
  assert.deepEqual(f.calls[1].context, [
    { source: "first line", translation: "第一行" },
  ]);
});

test("plain translated replies carry context without a source line", async (t) => {
  const f = harness({
    reads: [
      { source: "", translation: "第一行" },
      { source: "", translation: "第二行" },
      { same: true },
    ],
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.captions.length === 2);
  assert.deepEqual(f.captions, [
    { source: "", translation: "第一行" },
    { source: "", translation: "第二行" },
  ]);
  assert.equal(f.calls[1].previousSource, "");
  assert.equal(f.calls[1].previousTranslation, "第一行");
  assert.deepEqual(f.calls[1].context, [{ source: "", translation: "第一行" }]);
});

test("pause aborts the in-flight read and resumes afterwards", async (t) => {
  let aborted = false;
  let calls = 0;
  const f = harness({
    read: (image, options) => {
      calls++;
      if (calls === 1)
        return Promise.resolve({ source: "first line", translation: "第一行" });
      if (calls === 2)
        return new Promise((resolve, reject) => {
          options.signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(Error("aborted"));
            },
            { once: true },
          );
        });
      return Promise.resolve({ source: "second line", translation: "第二行" });
    },
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.captions.length === 1);
  await until(() => calls === 2);
  f.instance.pause();
  await until(() => aborted);
  await wait(30);
  assert.equal(calls, 2, "no model calls while paused");
  assert.equal(f.errors.length, 0);
  f.instance.resume();
  await until(() => f.captions.length === 2);
  assert.equal(f.captions[1].source, "second line");
});

test("a failed model read is reported without stopping the sampler", async (t) => {
  let calls = 0;
  const f = harness({
    read: async () => {
      calls++;
      if (calls === 1) throw Error("network");
      return { source: "recovered line", translation: "恢复的行" };
    },
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.errors.length === 1);
  await until(() => f.captions.length === 1);
  assert.equal(f.captions[0].translation, "恢复的行");
  assert.equal(f.instance.snapshot().translateFailed, 1);
});

test("the previous translation stays visible until the next subtitle is ready", async (t) => {
  let calls = 0;
  let release;
  const f = harness({
    read: () => {
      calls++;
      if (calls === 1)
        return Promise.resolve({ source: "first line", translation: "第一行" });
      if (calls === 2)
        return new Promise((resolve) => {
          release = resolve;
        });
      return Promise.resolve({ same: true });
    },
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.captions.length === 1 && calls === 2);
  await wait(20);
  assert.deepEqual(f.captions, [
    { source: "first line", translation: "第一行" },
  ]);
  release({ source: "second line", translation: "第二行" });
  await until(() => f.captions.length === 2);
  assert.deepEqual(f.captions[1], {
    source: "second line",
    translation: "第二行",
  });
});

test("silent video audio pauses model calls and speech wakes the scheduler", async (t) => {
  let voice = false;
  let calls = 0;
  const f = harness({
    voice: () => voice,
    read: async () => {
      calls++;
      return { source: "line " + calls, translation: "行 " + calls };
    },
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await wait(80);
  assert.equal(calls, 0, "silent video should not call the model");
  assert.ok(f.instance.snapshot().gatedSkips > 0);
  voice = true;
  await until(() => f.captions.length === 1);
  assert.equal(f.captions[0].source, "line 1");
  voice = false;
  const after = calls;
  await wait(80);
  assert.ok(calls <= after + 1);
});

test("slow model responses widen the post-caption polling gap", () => {
  const f = harness({});
  const watch = f.instance.watch;
  watch.interval = 350;
  watch.latency = 300;
  assert.equal(watch.freshDelay(), 105);
  watch.latency = 2000;
  assert.equal(watch.freshDelay(), 260);
  watch.latency = 500;
  assert.equal(watch.idleDelay(), 350);
  watch.latency = 2000;
  assert.equal(watch.idleDelay(), 600);
});
