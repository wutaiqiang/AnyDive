const test = require("node:test");
const assert = require("node:assert/strict");
const {
  checkScrollContext,
  changedView,
} = require("../app/pilot/scroll-context");
const { TaskState } = require("../app/pilot/task-state");
const { parse } = require("../app/pilot/dsl");
const identity = { pid: 20, bundle: "/Applications/Safari.app" };
const page = { ...identity, url: "https://example.test/news#list" };
const signal = () => new AbortController().signal;
const pixels = new Uint8Array(5760).fill(80);

test("same-app navigation and lost native URL proof retire a scroll before dispatch", async () => {
  for (const next of [{ ...page, url: "https://example.test/brazil" }, null]) {
    await assert.rejects(
      checkScrollContext(
        { foreground: identity, page },
        {
          signal: signal(),
          foreground: () => identity,
          page: async () => next,
        },
      ),
      { code: "scroll-context-changed" },
    );
  }
  await checkScrollContext(
    { foreground: identity, page },
    {
      signal: signal(),
      foreground: () => identity,
      page: async () => ({ ...page }),
    },
  );
});
test("foreground changes during a native read and cancellation never release old scrolls", async () => {
  let current = identity;
  await assert.rejects(
    checkScrollContext(
      { foreground: identity, page },
      {
        signal: signal(),
        foreground: () => current,
        page: async () => {
          current = { ...identity, pid: 21 };
          return page;
        },
      },
    ),
    { code: "scroll-context-changed" },
  );
  const controller = new AbortController();
  await assert.rejects(
    checkScrollContext(
      { page },
      {
        signal: controller.signal,
        page: async () => {
          controller.abort();
          return page;
        },
      },
    ),
    { name: "AbortError" },
  );
});
test("visual fallback tolerates cursor/local animation but rejects a broadly replaced page", async () => {
  const noisy = pixels.slice();
  for (let y = 20; y < 31; y++)
    for (let x = 10; x < 25; x++) noisy[y * 96 + x] = 230;
  assert.equal(changedView(pixels, noisy), false);
  const other = pixels.map(() => 150);
  assert.equal(changedView(pixels, other), true);
  await checkScrollContext(
    { sample: pixels },
    { signal: signal(), sample: async () => noisy },
  );
  for (const value of [other, null])
    await assert.rejects(
      checkScrollContext(
        { sample: pixels },
        { signal: signal(), sample: async () => value },
      ),
      { code: "scroll-context-changed" },
    );
});
test("moderate scroll limits apply inside general tasks, not just exact scroll phrases", () => {
  const task = new TaskState("寻找巴西的新闻并打开", { app: "Safari" });
  assert.equal(task.before(parse("scroll 400")), null);
  assert.equal(task.before(parse("scroll 1400")).code, "scroll-size");
  assert.equal(
    task.scrollViolation(parse("scroll 1400")[0]).code,
    "scroll-size",
  );
  assert.equal(
    task.before(parse("scroll 400\nscroll 400")).code,
    "scroll-amount",
  );
  assert(task.scrollProbe(parse("press pagedown")[0]));
  assert.equal(
    task.scrollProbe(parse("press down")[0]),
    null,
    "arrows can select menu items",
  );
  const edge = new TaskState("往下滑到底");
  assert.equal(edge.before(parse("scroll 1400")), null);
});
