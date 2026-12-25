const { test } = require("node:test");
const assert = require("node:assert/strict");
const { WebDigest, parsePage } = require("../app/harness/web-digest");

test("page parsing keeps compact metadata, headings, links and visible text", () => {
  const page = parsePage(
    `<!doctype html><html><head>
      <title>Example &amp; Guide</title>
      <meta content="A useful summary" name="description">
      <style>.hidden{display:none}</style>
      <script>window.secret = "never include this";</script>
    </head><body>
      <h1>First &lt;Heading&gt;</h1>
      <h2>Second Heading</h2>
      <a href="/docs/start#intro">Start here</a>
      <p>Visible body text.</p>
    </body></html>`,
    "https://example.com/guide",
  );
  assert.equal(page.title, "Example & Guide");
  assert.equal(page.description, "A useful summary");
  assert.deepEqual(page.headings, ["First <Heading>", "Second Heading"]);
  assert.deepEqual(page.links, [
    { text: "Start here", href: "https://example.com/docs/start" },
  ]);
  assert.match(page.text, /Visible body text/);
  assert.doesNotMatch(page.text, /never include this|display:none/);
});

test("web digest deduplicates fetches, expires entries and returns the newest page", async () => {
  let now = 1000;
  let calls = 0;
  let release;
  const digest = new WebDigest({
    clock: () => now,
    maxAge: 500,
    fetchHtml: () => {
      calls++;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  const first = digest.prefetch("https://example.com/a");
  const second = digest.prefetch("https://example.com/a#section");
  assert.equal(calls, 1);
  release("<title>A</title><body>hello</body>");
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.title, "A");
  assert.equal(b.title, "A");
  assert.match(digest.get("https://example.com/a").text, /hello/);
  assert.equal(digest.latest().title, "A");
  now = 1600;
  assert.equal(digest.get("https://example.com/a"), null);
});

test("web digest ignores invalid URLs and backs off failed fetches", async () => {
  let now = 1000;
  let calls = 0;
  const digest = new WebDigest({
    clock: () => now,
    retryAfter: 1000,
    fetchHtml: async () => {
      calls++;
      throw Error("offline");
    },
  });
  assert.equal(await digest.prefetch("file:///tmp/page.html"), null);
  assert.equal(calls, 0);
  assert.equal(await digest.prefetch("https://example.com/a"), null);
  assert.equal(await digest.prefetch("https://example.com/a"), null);
  assert.equal(calls, 1);
  now = 2100;
  assert.equal(await digest.prefetch("https://example.com/a"), null);
  assert.equal(calls, 2);
});

test("reset fences old prewarm from repopulating page memory or overwriting a new fetch", async () => {
  const old = Promise.withResolvers(),
    fresh = Promise.withResolvers();
  let count = 0;
  const signals = [];
  const digest = new WebDigest({
    fetchHtml: (_, { signal }) => {
      signals.push(signal);
      return ++count === 1 ? old.promise : fresh.promise;
    },
  });
  const before = digest.prefetch("https://example.com/a");
  digest.reset();
  const after = digest.prefetch("https://example.com/a");
  fresh.resolve("<title>New</title><p>new page</p>");
  assert.equal((await after).title, "New");
  old.resolve("<title>Old</title><p>old page</p>");
  assert.equal(await before, null);
  assert.equal(digest.get("https://example.com/a").title, "New");
  assert(signals[0].aborted);
});

test("a cancelled borrower does not stop a shared page prewarm", async () => {
  const late = Promise.withResolvers(),
    a = new AbortController(),
    b = new AbortController();
  let shared;
  const digest = new WebDigest({
    fetchHtml: (_, { signal }) => {
      shared = signal;
      return late.promise;
    },
  });
  const first = digest.prefetch("https://example.com/a", { signal: a.signal });
  const second = digest.prefetch("https://example.com/a", { signal: b.signal });
  a.abort();
  assert.equal(await first, null);
  assert(!shared.aborted);
  late.resolve("<title>Shared</title><p>data</p>");
  assert.equal((await second).title, "Shared");
  assert.equal(digest.pending.size, 0);
});

test("last cancelled reader releases a stalled fetch without caching a failure", async () => {
  const late = Promise.withResolvers(),
    controller = new AbortController();
  let shared;
  const digest = new WebDigest({
    fetchHtml: (_, { signal }) => {
      shared = signal;
      return late.promise;
    },
  });
  const pending = digest.prefetch("https://example.com/a", {
    signal: controller.signal,
  });
  controller.abort();
  assert.equal(await pending, null);
  assert(shared.aborted);
  late.resolve("<title>Late</title><p>ignored</p>");
  await new Promise(setImmediate);
  assert.equal(digest.get("https://example.com/a"), null);
  assert.equal(digest.failures.size, 0);
  assert.equal(digest.pending.size, 0);
});

test("page prewarm concurrency is bounded and aborted cache reads return nothing", async () => {
  const late = Promise.withResolvers();
  const digest = new WebDigest({
    maxEntries: 1,
    fetchHtml: () => late.promise,
  });
  const first = digest.prefetch("https://example.com/a");
  assert.equal(await digest.prefetch("https://example.com/b"), null);
  late.resolve("<title>Cached</title><p>data</p>");
  await first;
  const controller = new AbortController();
  controller.abort();
  assert.equal(
    await digest.prefetch("https://example.com/a", {
      signal: controller.signal,
    }),
    null,
  );
});
