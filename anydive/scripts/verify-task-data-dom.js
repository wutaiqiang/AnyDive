// Node + a local Chromium executable. No Electron profile, credentials,
// microphone, desktop input or external service is used; HTTP stays on loopback.
// ANYDIVE_LAYOUT_BROWSER=/path/to/chromium node scripts/verify-task-data-dom.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { collectTaskPage, parseCollection } = require("../app/browser-task-dom");
const http = require("node:http");

const executable = process.env.ANYDIVE_LAYOUT_BROWSER;
if (!executable) throw Error("Set ANYDIVE_LAYOUT_BROWSER to a local Chromium.");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-task-data-"));
const child = spawn(
  executable,
  [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    "--window-size=2000,1300",
    "--remote-debugging-pipe",
    "--user-data-dir=" + directory,
  ],
  { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
);
let pageLoaded;
let sequence = 0;
let buffer = "";
const pending = new Map();
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    child.stdio[3].write(
      JSON.stringify({ id, method, params, sessionId }) + "\0",
    );
  });
child.stdio[4].setEncoding("utf8");
child.stdio[4].on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\0")) !== -1) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.method === "Page.loadEventFired") {
      pageLoaded?.();
      pageLoaded = null;
    }
    const request = pending.get(message.id);
    if (!request) continue;
    pending.delete(message.id);
    if (message.error) request.reject(Error(message.error.message));
    else request.resolve(message.result);
  }
});
child.stderr.on("data", () => {});
child.once("error", failPending);
child.once("exit", (code) => failPending(Error("Chromium exited: " + code)));
function failPending(error) {
  for (const request of pending.values()) request.reject(error);
  pending.clear();
}
const deadline = setTimeout(() => {
  failPending(Error("Collection verification timed out"));
  child.kill("SIGKILL");
}, 45000);

async function verify() {
  const html = `<!doctype html><title>Loaded news list</title><body>
    <h1>新闻候选</h1>
    <article><time datetime="2026-12-30T08:30:00+08:00">2026年12月30日 08:30</time><a href="/story?edition=zh&n=1#paragraph"><span>中国</span> <b>新闻一</b><span hidden>hidden title secret</span></a></article>
    <a href="/story?edition=zh&n=1#paragraph">重复条目</a>
    <div hidden><a href="/hidden">hidden secret</a></div>
    <div style="display:none"><a href="/none">none secret</a></div>
    <div style="visibility:hidden"><a href="/invisible">invisible secret</a></div>
    <div style="opacity:0"><a href="/transparent">transparent secret</a></div>
    <div aria-hidden="true"><a href="/aria-hidden">aria secret</a></div>
    <div contenteditable="true"><a href="/draft">editable secret</a></div>
    <input value="input secret"><textarea>textarea secret</textarea>
    <a href="javascript:void(0)">script link</a><a href="https://user:password@example.test/">credential link</a>
    <iframe srcdoc="<a href='/nested'>iframe secret</a>"></iframe>
    <section style="margin-top:3000px"><a href="/offscreen?q=2#rest" aria-label="Offscreen loaded article">图标</a></section>
    <a href="/named" title="Named article"><img alt="image"></a>
    <p>Visible article paragraph <span style="display:none">paragraph secret</span></p>
    <script type="application/json">{"key":"script secret"}</script>
  </body>`;
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(html);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/list?edition=zh#top`;
    const { targetId } = await send("Target.createTarget", {
      url: "about:blank",
    });
    const { sessionId } = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const cdp = (method, params) => send(method, params, sessionId);
    const run = async (expression) => {
      const r = await cdp("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails)
        throw Error(
          r.exceptionDetails.exception?.description || r.exceptionDetails.text,
        );
      return r.result.value;
    };
    await cdp("Page.enable");
    await cdp("Page.navigate", { url });
    await run(
      `document.readyState === 'complete' ? true : new Promise(r => addEventListener('load',r,{once:true}))`,
    );
    const collect = async (kind = "links", limit = 8) =>
      parseCollection(
        await run(
          `(${collectTaskPage.toString()})(${JSON.stringify(kind)},${limit})`,
        ),
        kind,
        limit,
      );
    const links = await collect();
    assert(links);
    assert.equal(links.url, url);
    assert.deepEqual(
      links.records.map((r) => r.title),
      ["中国 新闻一", "Offscreen loaded article", "Named article"],
    );
    assert.equal(
      links.records[0].url,
      new URL("/story?edition=zh&n=1#paragraph", url).href,
    );
    assert.equal(links.coverage.omittedFrames, 1);
    assert.equal(links.records[0].position, 1);
    assert.deepEqual(links.records[0].timeEvidence, {
      text: "2026年12月30日 08:30",
      datetime: "2026-12-30T08:30:00+08:00",
    });
    assert.equal(links.records[1].timeEvidence, undefined);
    assert.equal(
      links.coverage.ordering,
      "document-order-not-publication-order",
    );
    assert.equal(links.coverage.truncated, false);
    const one = await collect("links", 1);
    assert.equal(one.coverage.reason, "item-limit");
    assert.equal(one.records.length, 1);
    const page = await collect("page");
    assert(page);
    assert.match(page.records[0].text, /Visible article paragraph/);
    assert.doesNotMatch(page.records[0].text, /secret/);
    assert.equal(page.records[0].url, url);
    const previous = links.documentRevision;
    const loaded = new Promise((r) => {
      pageLoaded = r;
    });
    await cdp("Page.reload", { ignoreCache: true });
    await loaded;
    assert.notEqual(
      (await collect()).documentRevision,
      previous,
      "same-URL reload is a different document",
    );
    await run(`document.body.innerHTML='<p>'+ 'word '.repeat(3000)+'</p>'`);
    const long = await collect("page");
    assert.equal(long.coverage.reason, "text-limit");
    assert(long.records[0].text.length <= 10000);
    await run(`document.body.innerHTML='<span>x</span>'.repeat(7000)`);
    assert.equal((await collect()).coverage.reason, "scan-budget");
    console.log(
      "PASS: rendered nested/offscreen links, hidden/editable exclusions, exact URLs, iframe omissions, item/text/scan limits, same-URL reload identity",
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
}
verify()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    clearTimeout(deadline);
    child.kill("SIGKILL");
    await new Promise((r) =>
      child.exitCode !== null ? r() : child.once("exit", r),
    );
    fs.rmSync(directory, { recursive: true, force: true });
  });
