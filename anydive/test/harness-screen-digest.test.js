const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ScreenDigest } = require("../app/harness/screen-digest");

test("screen digest caches by image hash and expires", () => {
  let now = 1000;
  const digest = new ScreenDigest({ clock: () => now, maxAge: 500 });
  const first = digest.update("image-a", { frame: 3, app: "Safari" });
  assert.equal(first.frame, 3);
  assert.equal(first.app, "Safari");
  assert.equal(digest.fresh("image-a"), true);
  assert.equal(digest.fresh("image-b"), false);
  now = 1400;
  digest.update("image-a", { frame: 4 });
  assert.equal(digest.get().frame, 3);
  now = 2000;
  assert.equal(digest.get(), null);
  const next = digest.update("image-b", { frame: 5 });
  assert.notEqual(next.hash, first.hash);
  assert.equal(digest.get().frame, 5);
});

test("screen digest runs background analysis once per screen", async () => {
  const digest = new ScreenDigest();
  let calls = 0;
  digest.update(
    "image-a",
    { frame: 1 },
    {
      analyze: async () => {
        calls++;
        return {
          words: [{ text: "发送", confidence: 0.9 }],
          controls: [["button", "发送", 500, 900]],
          methodControls: [
            {
              window: "w",
              id: "c",
              role: "button",
              name: "发送",
              left: 450,
              top: 850,
              w: 100,
              h: 100,
            },
          ],
          summary: "chat",
        };
      },
    },
  );
  digest.update("image-a", { frame: 2 });
  const result = await digest.wait();
  assert.equal(calls, 1);
  assert.equal(result.summary, "chat");
  assert.equal(result.words[0].text, "发送");
  assert.deepEqual(result.controls[0], ["button", "发送", 500, 900]);
  assert.equal(result.methodControls[0].id, "c");
  assert.equal(result.analyzed, true);
  assert.equal(Number.isFinite(result.analyzedAt), true);
});

test("screen digest backfills a frame cached without an analyzer", async () => {
  const digest = new ScreenDigest();
  const raw = digest.update("image-a", { frame: 1 });
  assert.equal(raw.analyzed, false);
  let calls = 0;
  digest.update(
    "image-a",
    { frame: 1 },
    {
      analyze: async () => {
        calls++;
        return { controls: [["button", "发送", 500, 900]] };
      },
    },
  );
  const result = await digest.wait();
  assert.equal(calls, 1);
  assert.equal(result.analyzed, true);
  assert.equal(result.controls[0][1], "发送");
});

test("cancelled same-hash analysis cannot overwrite or block a new analysis", async () => {
  const digest = new ScreenDigest();
  const old = Promise.withResolvers(),
    started = Promise.withResolvers();
  const controller = new AbortController();
  digest.update(
    "same",
    {},
    {
      signal: controller.signal,
      analyze: () => {
        started.resolve();
        return old.promise;
      },
    },
  );
  await started.promise;
  controller.abort();
  digest.update("same", {}, { analyze: async () => ({ summary: "current" }) });
  assert.equal((await digest.wait()).summary, "current");
  old.resolve({ summary: "obsolete" });
  await new Promise(setImmediate);
  assert.equal(digest.get().summary, "current");
});

for (const changed of [
  { app: "Mail" },
  { displayId: 2 },
  { displayBounds: { x: -1200, y: 0, width: 1200, height: 800 } },
  { scaleFactor: 2 },
]) {
  test(`identical pixels cannot reuse semantic controls after context changes: ${JSON.stringify(changed)}`, async () => {
    const digest = new ScreenDigest();
    const context = {
      app: "Safari",
      displayId: 1,
      displayBounds: { x: 0, y: 0, width: 1200, height: 800 },
      scaleFactor: 1,
    };
    digest.update("same", context, {
      analyze: async () => ({ controls: [["button", "old", 100, 100]] }),
    });
    await digest.wait();
    const fresh = digest.update(
      "same",
      { ...context, ...changed },
      { analyze: async () => ({ controls: [["button", "new", 800, 800]] }) },
    );
    assert.equal(fresh.controls, null);
    assert.equal((await digest.wait()).controls[0][1], "new");
  });
}

test("replacing/resetting a digest aborts analysis and releases a noncooperative reader", async () => {
  const digest = new ScreenDigest(),
    started = Promise.withResolvers(),
    late = Promise.withResolvers();
  let signal;
  digest.update(
    "old",
    { app: "Mail" },
    {
      analyze: (_, __, options) => {
        signal = options.signal;
        started.resolve();
        return late.promise;
      },
    },
  );
  await started.promise;
  const waiting = digest.wait();
  digest.reset();
  assert.equal(await waiting, null);
  assert(signal.aborted);
  digest.update(
    "fresh",
    { app: "Safari" },
    { analyze: async () => ({ summary: "current" }) },
  );
  await digest.wait();
  late.resolve({ summary: "old" });
  await new Promise(setImmediate);
  assert.equal(digest.get().summary, "current");
});

test("digest owns its geometry snapshot even if the caller mutates the display bounds", async () => {
  const digest = new ScreenDigest(),
    bounds = { x: 0, y: 0, width: 800, height: 600 };
  digest.update(
    "same",
    { displayBounds: bounds },
    { analyze: async () => ({ summary: "old" }) },
  );
  await digest.wait();
  bounds.width = 1200;
  const changed = digest.update("same", { displayBounds: bounds });
  assert.equal(changed.analyzed, false);
  assert.equal(changed.summary, null);
});
