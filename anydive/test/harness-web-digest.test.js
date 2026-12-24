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
