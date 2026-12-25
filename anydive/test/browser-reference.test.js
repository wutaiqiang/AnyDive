const test = require("node:test");
const assert = require("node:assert/strict");
const {
  BrowserReference,
  scriptFor,
  parseReference,
} = require("../app/browser-reference");
const chrome = "/Applications/Google Chrome.app";
const page = () =>
  JSON.stringify({
    version: 1,
    url: "https://example.test/account?code=private#secret",
    title: "Example",
    text: "Visible text",
    headings: ["Hello"],
    controls: [
      {
        role: "link",
        label: "Next",
        href: "https://example.test/next?token=private",
        disabled: false,
      },
    ],
  });
function fixture(options = {}) {
  let enabled = true,
    target = chrome,
    context = "intent:1",
    calls = 0;
  const reports = [];
  const reader = new BrowserReference({
    enabled: () => enabled,
    target: () => target,
    context: () => context,
    exec: async () => {
      calls++;
      return { stdout: page() };
    },
    report: (s) => reports.push(s),
    ...options,
  });
  return {
    reader,
    reports,
    calls: () => calls,
    enable: (v) => {
      enabled = v;
    },
    target: (v) => {
      target = v;
    },
    context: (v) => {
      context = v;
    },
  };
}
test("browser references are opt-in and do not run on unsupported apps", async () => {
  const f = fixture();
  f.enable(false);
  assert.equal(await f.reader.read(), null);
  f.enable(true);
  f.target("/Applications/Safari.app");
  assert.equal(await f.reader.read(), null);
  assert.equal(f.calls(), 0);
  f.target(chrome);
  assert.equal((await f.reader.read()).source, "browser-dom");
  assert.equal(f.calls(), 1);
});
test("only fixed Chrome read script is issued, with tab/window/URL/private checks", () => {
  const script = scriptFor(chrome);
  assert.match(script, /frontmost is false/);
  assert.match(script, /mode of front window as text/);
  assert.match(script, /id of active tab of front window\) is not tabId/);
  assert.match(script, /URL of active tab of front window\) is not beforeUrl/);
  assert.doesNotMatch(
    script,
    /document\.cookie|localStorage|sessionStorage|\.click\(|fetch\(/,
  );
  assert.equal(scriptFor("/Applications/Notes.app"), null);
});
test("malformed output fails closed; only bounded known fields and sanitized URLs leave the parser", () => {
  for (const raw of [
    "",
    "not json",
    "null",
    "[]",
    "x".repeat(24001),
    JSON.stringify({
      version: 1,
      url: "file:///tmp/a",
      headings: [],
      controls: [],
    }),
  ])
    assert.equal(parseReference(raw), null);
  const value = JSON.parse(page());
  value.cookies = "secret";
  value.controls[0].onclick = "submit()";
  value.controls.push({ role: "script", label: "bad" });
  value.headings = ["x".repeat(1000)];
  const result = parseReference(JSON.stringify(value));
  assert.equal(result.url, "https://example.test/account");
  assert.equal(result.controls[0].href, "https://example.test/next");
  assert.equal(result.controls.length, 1);
  assert.equal(result.headings[0].length, 160);
  assert.equal(result.cookies, undefined);
  assert.equal(result.controls[0].onclick, undefined);
  value.controls = Array.from({ length: 33 }, () => ({
    role: "link",
    label: "too many",
  }));
  assert.equal(parseReference(JSON.stringify(value)), null);
});
test("new intent, foreground or permission change drops an otherwise valid late DOM reply", async () => {
  for (const change of [
    (f) => f.context("intent:2"),
    (f) => f.target("/Applications/Notes.app"),
    (f) => f.enable(false),
  ]) {
    let release;
    const f = fixture({
      exec: () =>
        new Promise((r) => {
          release = r;
        }),
    });
    const request = f.reader.read();
    await Promise.resolve();
    change(f);
    release({ stdout: page() });
    assert.equal(await request, null);
    assert.deepEqual(f.reports, []);
  }
});
test("single-flight drops excess reads rather than queueing or reusing another frame", async () => {
  let release;
  const f = fixture({
    exec: () =>
      new Promise((r) => {
        release = r;
      }),
  });
  const first = f.reader.read();
  assert.equal(await f.reader.read(), null);
  release({ stdout: page() });
  assert.equal((await first).title, "Example");
});
test("deadline bounds even a non-cooperating adapter and failures back off", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0,
    calls = 0,
    release;
  const f = fixture({
    clock: () => now,
    exec: () => {
      calls++;
      return new Promise((r) => {
        release = r;
      });
    },
  });
  const first = f.reader.read();
  await Promise.resolve();
  t.mock.timers.tick(350);
  assert.equal(await first, null);
  release({ stdout: page() });
  assert.equal(await f.reader.read(), null);
  assert.equal(calls, 1);
  now = 15001;
  f.reader.exec = async () => ({ stdout: page() });
  assert.equal((await f.reader.read()).title, "Example");
});
test("owner cancellation or explicit reset cannot poison the next read", async () => {
  for (const reset of [false, true]) {
    let release;
    const f = fixture({
      exec: () =>
        new Promise((r) => {
          release = r;
        }),
    });
    const controller = new AbortController();
    const first = f.reader.read({ signal: controller.signal });
    await Promise.resolve();
    if (reset) f.reader.reset();
    else controller.abort();
    assert.equal(await first, null);
    release({ stdout: page() });
    f.reader.exec = async () => ({ stdout: page() });
    assert.equal((await f.reader.read()).source, "browser-dom");
    assert.deepEqual(f.reports, ["ready"]);
  }
});
test("automation rejection and diagnostic failure do not break screen-only fallback", async () => {
  const f = fixture({
    exec: async () => {
      throw Error("Permission denied");
    },
  });
  assert.equal(await f.reader.read(), null);
  f.reader.reset();
  f.reader.exec = async () => ({ stdout: page() });
  f.reader.report = () => {
    throw Error("log unavailable");
  };
  assert.equal((await f.reader.read()).title, "Example");
});
test("visible video evidence is bounded read-only numeric state, not stream URLs or execution code", () => {
  const value = JSON.parse(page());
  value.media = [
    {
      currentTime: 42.25,
      duration: 300,
      paused: true,
      ended: false,
      seeking: false,
      muted: false,
      volume: 0.3,
      seekable: [[0, 300]],
      src: "https://private.invalid/token",
      onclick: "steal()",
    },
  ];
  const media = parseReference(JSON.stringify(value)).media;
  assert.deepEqual(media, [
    {
      currentTime: 42.25,
      duration: 300,
      paused: true,
      ended: false,
      seeking: false,
      muted: false,
      volume: 0.3,
      seekable: [[0, 300]],
    },
  ]);
  value.media[0].volume = 3;
  value.media[0].currentTime = -1;
  value.media[0].seekable = [[0, 3e9]];
  const invalid = parseReference(JSON.stringify(value)).media[0];
  assert.equal(invalid.volume, null);
  assert.equal(invalid.currentTime, null);
  assert.deepEqual(invalid.seekable, []);
  const script = scriptFor(chrome);
  assert.doesNotMatch(script, /\.play\(|\.pause\(|currentTime\s*=|volume\s*=/);
});
