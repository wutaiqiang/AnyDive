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
