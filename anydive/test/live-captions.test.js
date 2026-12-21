const test = require("node:test");
const assert = require("node:assert/strict");
const { LiveCaptions } = require("../app/live-captions");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, timeout = 1000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw Error("Timed out");
    await wait(5);
  }
}

function harness({ reads = [], stable = 2, translate, interval = 5 } = {}) {
  const captions = [];
  const errors = [];
  let index = 0;
  const instance = new LiveCaptions({
    grab: async () => ({ width: 1, height: 1, data: new Uint8Array(4) }),
    ocr: {
      recognize: async () => reads[Math.min(index++, reads.length - 1)],
    },
    translate: translate || (async (text) => "译文 " + text),
    onCaption: (caption) => captions.push(caption),
    onError: (error) => errors.push(error),
    interval,
    stable,
  });
  return { instance, captions, errors };
}

test("stable OCR lines are translated once even as frames repeat", async (t) => {
  const f = harness({
    reads: [
      { text: "hello world", confidence: 0.9 },
      { text: "hello world", confidence: 0.9 },
    ],
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.captions.length === 1);
  await wait(60);
  assert.deepEqual(f.captions, [
    { source: "hello world", translation: "译文 hello world" },
  ]);
});

test("weak OCR reads never become captions", async (t) => {
  const f = harness({
    reads: [{ text: "iiill", confidence: 0.2 }],
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await wait(60);
  assert.equal(f.captions.length, 0);
});

test("a paused sampler stops asking for frames and resumes afterwards", async (t) => {
  let calls = 0;
  const f = harness({
    reads: [
      { text: "first line", confidence: 0.9 },
      { text: "first line", confidence: 0.9 },
      { text: "second line", confidence: 0.9 },
      { text: "second line", confidence: 0.9 },
    ],
  });
  const original = f.instance.grab;
  f.instance.grab = async (signal) => {
    calls++;
    return original(signal);
  };
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.captions.length === 1);
  f.instance.pause();
  const paused = calls;
  await wait(50);
  assert.ok(calls <= paused + 1, "sampler keeps running while paused");
  f.instance.resume();
  await until(() => f.captions.length === 2);
  assert.equal(f.captions[1].source, "second line");
});

test("only the newest line is translated while an older request is pending", async (t) => {
  let release;
  const started = [];
  const f = harness({
    reads: [
      { text: "one", confidence: 0.9 },
      { text: "one", confidence: 0.9 },
      { text: "two", confidence: 0.9 },
      { text: "two", confidence: 0.9 },
    ],
    translate: (text) => {
      started.push(text);
      return new Promise((resolve) => {
        if (text === "one") release = () => resolve("一");
        else resolve("二");
      });
    },
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => started.length === 1);
  await until(() => f.instance.pending === "two");
  release();
  await until(() => f.captions.length === 2);
  assert.deepEqual(
    f.captions.map((c) => c.translation),
    ["一", "二"],
  );
});

test("translation failures are reported without stopping the sampler", async (t) => {
  let attempts = 0;
  const f = harness({
    reads: [
      { text: "broken line", confidence: 0.9 },
      { text: "broken line", confidence: 0.9 },
    ],
    translate: async (text) => {
      attempts++;
      if (attempts === 1) throw Error("network");
      return "好了 " + text;
    },
  });
  t.after(() => f.instance.stop());
  f.instance.start();
  await until(() => f.errors.length === 1);
  f.instance.surface("broken line");
  await until(() => f.captions.length === 1);
  assert.equal(f.captions[0].translation, "好了 broken line");
});
