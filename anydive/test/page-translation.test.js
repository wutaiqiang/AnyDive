const test = require("node:test");
const assert = require("node:assert/strict");
const { PageTranslation } = require("../app/page-translation");
const { HarnessBus } = require("../app/harness/bus");
const tick = () => new Promise(setImmediate);
function fixture(options = {}) {
  const harness = new HarnessBus();
  harness.beginGoal("send to the correct recipient");
  const translation = new PageTranslation({
    harness,
    snapshot: async () => ({ title: "news", text: "original" }),
    frame: async () => "image",
    translatePage: async () => ({ translation: "translated" }),
    translateImage: async () => ({ source: "screen", translation: "fallback" }),
    ...options,
  });
  return { harness, translation };
}

test("one-shot translation is read-only and does not replace or complete desktop Goal", async () => {
  let received;
  const { harness, translation } = fixture({
    translatePage: async (_, page, options) => {
      received = options;
      assert.equal(page.text, "original");
      return { translation: "translated" };
    },
  });
  const goal = harness.goalCurrent();
  assert.deepEqual(await translation.run({}, { target: "English" }), {
    source: "news",
    translation: "translated",
  });
  assert.equal(received.target, "English");
  assert(received.signal);
  assert.deepEqual(harness.goalCurrent(), goal);
  assert.equal(harness.work.active.size, 0);
});

for (const stage of [
  "snapshot",
  "frame",
  "translatePage",
  "translateImage",
  "validate",
]) {
  test(`cancellation retires noncooperative page ${stage} and ignores its late answer`, async () => {
    const started = Promise.withResolvers(),
      late = Promise.withResolvers();
    let next = 0;
    const overrides = {
      [stage]: async (...args) => {
        started.resolve(args);
        return late.promise;
      },
    };
    if (["frame", "translateImage"].includes(stage))
      overrides.snapshot = async () => null;
    const { harness, translation } = fixture(overrides);
    const controller = new AbortController();
    const pending = translation
      .run(
        {},
        {
          signal: controller.signal,
          ...(stage === "validate" && { validate: overrides.validate }),
        },
      )
      .then(() => {
        next++;
      });
    const rejected = assert.rejects(pending, { name: "AbortError" });
    await started.promise;
    controller.abort();
    await rejected;
    assert.equal(harness.work.active.size, 0);
    late.resolve({ source: "old", translation: "obsolete" });
    await tick();
    assert.equal(next, 0);
    assert.equal(translation.active, null);
  });
}

test("source closure cancels only translation and preserves independent text work", async () => {
  const started = Promise.withResolvers(),
    late = Promise.withResolvers();
  const { harness, translation } = fixture({
    translatePage: () => {
      started.resolve();
      return late.promise;
    },
  });
  const text = harness.beginWork({ kind: "planner" });
  const pending = translation.run({});
  const rejected = assert.rejects(pending, /screen closed/);
  await started.promise;
  harness.invalidateSource("screen", "screen closed");
  await rejected;
  assert(text.current());
  text.close();
  late.resolve({ translation: "old" });
});

test("replacement translations cannot clear a newer worker", async () => {
  const first = Promise.withResolvers(),
    second = Promise.withResolvers();
  let count = 0;
  const { translation } = fixture({
    translatePage: () => (++count === 1 ? first.promise : second.promise),
  });
  const old = translation.run({});
  const rejected = assert.rejects(old, { name: "AbortError" });
  await tick();
  const fresh = translation.run({});
  const owner = translation.active;
  await rejected;
  assert.equal(translation.active, owner);
  first.resolve({ translation: "old" });
  second.resolve({ translation: "new" });
  assert.equal((await fresh).translation, "new");
});

test("app/tab change and stale Goal token cannot publish", async () => {
  const { harness, translation } = fixture();
  await assert.rejects(translation.run({}, { valid: () => false }), {
    name: "AbortError",
  });
  await assert.rejects(translation.run({}, { validate: async () => false }), {
    name: "AbortError",
  });
  const token = harness.goalToken();
  harness.replaceGoal("new goal");
  await assert.rejects(translation.run({}, { token }), { name: "AbortError" });
  assert.equal(harness.work.active.size, 0);
});
