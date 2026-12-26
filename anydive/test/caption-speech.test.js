const test = require("node:test");
const assert = require("node:assert/strict");
const { CaptionSpeechQueue } = require("../app/caption-speech");

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test("a new caption waits for the line already being spoken", async () => {
  const said = [];
  let release;
  const first = new Promise((resolve) => (release = resolve));
  const queue = new CaptionSpeechQueue({
    say: async (text, rate) => {
      said.push({ text, rate });
      if (said.length === 1) await first;
    },
    mergeChars: 5,
  });
  queue.push("first sentence");
  await tick();
  queue.push("second sentence");
  queue.push("third sentence");
  assert.deepEqual(said, [{ text: "first sentence", rate: 1 }]);
  release();
  await tick(20);
  assert.deepEqual(
    said.map((item) => item.text),
    ["first sentence", "second sentence", "third sentence"],
  );
});

test("short captions in one burst are joined into natural speech", async () => {
  const said = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const queue = new CaptionSpeechQueue({
    say: async (text, rate) => {
      said.push({ text, rate });
      if (said.length === 1) await gate;
    },
  });
  queue.push("opening line");
  await tick();
  queue.push("I don't know");
  queue.push("what you mean");
  release();
  await tick(20);
  assert.deepEqual(said, [
    { text: "opening line", rate: 1 },
    { text: "I don't know what you mean", rate: 1.12 },
  ]);
});

test("a growing backlog raises the speech rate and keeps order", async () => {
  const rates = [];
  const said = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const queue = new CaptionSpeechQueue({
    say: async (text, rate) => {
      said.push(text);
      rates.push(rate);
      if (said.length === 1) await gate;
    },
    mergeChars: 1,
    rate: 1,
  });
  queue.push("one");
  await tick();
  queue.push("two");
  queue.push("three");
  queue.push("four");
  release();
  await tick(20);
  assert.deepEqual(said, ["one", "two", "three", "four"]);
  assert.ok(rates[1] >= 1.3, "backlog should speed up speech");
  assert.ok(rates.at(-1) < 1.6);
  assert.equal(queue.snapshot().spoken, 4);
});

test("captions wait while an assistant reply is speaking and clear cancels the queue", async () => {
  const said = [];
  let busy = true;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const queue = new CaptionSpeechQueue({
    say: async (text) => {
      said.push(text);
      if (said.length === 1) await gate;
    },
    busy: () => busy,
    pollMs: 5,
    mergeChars: 2,
  });
  queue.push("waiting line");
  await tick(20);
  assert.deepEqual(said, []);
  busy = false;
  await tick(20);
  assert.deepEqual(said, ["waiting line"]);
  queue.push("stale line");
  queue.clear();
  release();
  await tick(20);
  assert.deepEqual(said, ["waiting line"]);
});

test("a revised key replaces the queued line instead of repeating it", async () => {
  const said = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const queue = new CaptionSpeechQueue({
    say: async (text) => {
      said.push(text);
      if (said.length === 1) await gate;
    },
    mergeChars: 2,
  });
  queue.push("first");
  await tick();
  queue.push("draft line", { key: "line-2" });
  queue.push("final line", { key: "line-2" });
  release();
  await tick(20);
  assert.deepEqual(said, ["first", "final line"]);
});

test("caption TTL is checked again after an owner reply, not just before waiting", async () => {
  let now = 0,
    busy = true,
    waiting;
  const said = [];
  const queue = new CaptionSpeechQueue({
    clock: () => now,
    busy: () => busy,
    maxAgeMs: 100,
    sleep: () =>
      new Promise((r) => {
        waiting = r;
      }),
    say: async (text) => said.push(text),
  });
  queue.push("outdated subtitle");
  now = 101;
  busy = false;
  waiting();
  await tick();
  assert.deepEqual(said, []);
  assert.equal(queue.snapshot().dropped, 1);
  queue.push("current subtitle");
  await tick();
  assert.deepEqual(said, ["current subtitle"]);
});

test("merged subtitle narration retains every origin rather than the queue-draining input", async () => {
  const trace = require("../app/interaction-trace");
  const a = trace.create("system"),
    b = trace.create("screen"),
    later = trace.create("voice");
  let busy = true,
    resume;
  const seen = [];
  const queue = new CaptionSpeechQueue({
    busy: () => busy,
    sleep: () =>
      new Promise((r) => {
        resume = r;
      }),
    say: async (text) => seen.push({ text, origin: trace.current() }),
  });
  trace.run(a, () => queue.push("first line"));
  trace.run(b, () => queue.push("second line"));
  busy = false;
  trace.run(later, () => resume());
  await tick();
  assert.deepEqual(seen, [
    {
      text: "first line second line",
      origin: { ...a, relatedInteractionIds: [b.interactionId] },
    },
  ]);
});
