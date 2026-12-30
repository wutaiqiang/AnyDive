// Browser checks for the private evidence viewer, not Mac/client acceptance.
// No media devices, model calls, credentials or Electron runtime are used.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn, spawnSync } = require("node:child_process");
const video = require("../docs/information-flow/review-video");
const {
  rows,
  snapshot,
  concurrencyPeak,
  visibleResponses,
  bottlenecks,
} = require("../docs/information-flow/review-streams");

const executable = process.env.ANYDIVE_LAYOUT_BROWSER;
if (!executable) throw Error("Set ANYDIVE_LAYOUT_BROWSER to a local Chromium.");
const url = process.env.ANYDIVE_REVIEW_URL;
const entryUrl = process.env.ANYDIVE_REVIEW_ENTRY_URL;
if (!url)
  throw Error("Set ANYDIVE_REVIEW_URL to an authorized local review URL.");
const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), "anydive-review-browser-"),
);
const child = spawn(
  executable,
  [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    "--remote-debugging-pipe",
    `--user-data-dir=${directory}`,
  ],
  { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
);
let sequence = 0;
let buffer = "";
const pending = new Map();
const errors = [];
const requests = [];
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
    if (message.method === "Runtime.exceptionThrown")
      errors.push(message.params.exceptionDetails);
    if (message.method === "Network.requestWillBeSent")
      requests.push(message.params.request.url);
    if (message.method === "Network.loadingFailed") errors.push(message.params);
    if (
      message.method === "Network.responseReceived" &&
      message.params.response.status >= 400
    )
      errors.push(message.params.response);
    const request = pending.get(message.id);
    if (!request) continue;
    pending.delete(message.id);
    if (message.error) request.reject(Error(message.error.message));
    else request.resolve(message.result);
  }
});
const fail = (error) => {
  for (const request of pending.values()) request.reject(error);
  pending.clear();
};
child.stderr.on("data", () => {});
child.once("error", fail);
child.once("exit", (code) => fail(Error(`Chromium exited: ${code}`)));
const deadline = setTimeout(
  () => {
    fail(Error("Private review verification timed out"));
    child.kill("SIGKILL");
  },
  process.env.ANYDIVE_REVIEW_EXPORT ? 150000 : 65000,
);

async function verify() {
  const { targetId } = await send("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const cdp = (method, params) => send(method, params, sessionId);
  const run = async (expression) => {
    const result = await cdp("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
    return result.result.value;
  };
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  if (entryUrl) {
    await cdp("Page.navigate", { url: entryUrl });
    let entryReady = false;
    for (let i = 0; i < 100; i++) {
      try {
        entryReady = await run(
          "document.documentElement.dataset.flowReady === 'true' && !!document.getElementById('real-review-link')",
        );
      } catch {}
      if (entryReady) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(entryReady, "home page exposes the opt-in review entry");
    await cdp("Network.enable");
    await run("document.getElementById('real-review-link').click()");
  } else {
    await cdp("Network.enable");
    await cdp("Page.navigate", { url });
  }
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      ready = await run(
        "document.documentElement.dataset.reviewReady === 'true'",
      );
    } catch {}
    if (ready) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(ready, "private page ready");
  await cdp("Page.bringToFront");
  assert.equal(
    await run("document.getElementById('current-architecture').dataset.ready"),
    "true",
  );
  assert.equal(
    await run(
      "document.getElementById('current-architecture').dataset.playing",
    ),
    "false",
  );
  assert.equal(
    await run("document.querySelectorAll('.architecture-node').length"),
    11,
  );
  const seekArchitecture = (at) =>
    run(
      `document.getElementById('architecture-cursor').value=${at}; document.getElementById('architecture-cursor').dispatchEvent(new Event('input'))`,
    );
  assert.equal(
    await run("document.querySelectorAll('.architecture-loop').length"),
    2,
  );
  await seekArchitecture(2500);
  assert.equal(
    await run(
      "document.querySelectorAll('.architecture-loop[data-running=true]').length",
    ),
    2,
    "both closed loops run on the same cursor",
  );
  assert.deepEqual(
    await run(
      "[...document.querySelectorAll('.architecture-loop[data-loop=fast] .architecture-loop-step[data-active=true]')].map(n=>n.dataset.stage)",
    ),
    ["1", "3"],
    "fast planning and independent evidence overlap within the loop",
  );
  await run("document.querySelector('[data-loop-focus=slow]').click()");
  assert.equal(
    await run(
      "document.getElementById('current-architecture').dataset.position",
    ),
    "2500",
  );
  assert.equal(
    await run(
      "document.getElementById('current-architecture').dataset.loopFocus",
    ),
    "slow",
  );
  assert.equal(
    await run("document.querySelector('[data-node=hand]').dataset.dimmed"),
    "true",
  );
  assert.equal(
    await run(
      "document.querySelectorAll('.architecture-loop[data-running=true]').length",
    ),
    2,
    "focus changes styling, not the running lanes",
  );
  await run("document.querySelector('[data-loop-focus=all]').click()");
  assert.equal(
    await run(
      "document.querySelectorAll('.architecture-node[data-busy=true]').length",
    ),
    3,
    "slow reasoning, independent eye and next-step planning overlap",
  );
  assert.equal(
    await run(
      "JSON.parse(document.getElementById('architecture-payload').textContent).requests.find(r=>r.id==='S1').output",
    ),
    undefined,
  );
  await run(
    "window.archSlow = [...document.querySelectorAll('.architecture-job')].find(n=>n.textContent.startsWith('S1')); document.getElementById('architecture-next').click()",
  );
  assert.equal(
    await run(
      "window.archSlow.isConnected && window.archSlow.dataset.state==='running'",
    ),
    true,
    "another event preserves the in-flight slow badge",
  );
  await run(
    "document.querySelector('[data-node=verify]').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))",
  );
  assert.match(
    await run(
      "document.getElementById('architecture-detail-code').textContent",
    ),
    /action-attention\.js/,
  );
  await run("document.getElementById('architecture-play').click()");
  await new Promise((resolve) => setTimeout(resolve, 180));
  await run("document.getElementById('architecture-play').click()");
  const paused = await run(
    "document.getElementById('current-architecture').dataset.position",
  );
  const particles = await run(
    "[...document.querySelectorAll('.architecture-packet, .architecture-loop-packet')].map(p=>[p.getAttribute('cx'),p.getAttribute('cy')])",
  );
  const loopPulse = await run(
    "[...document.querySelectorAll('.architecture-loop-step')].map(n=>n.style.getPropertyValue('--pulse'))",
  );
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(
    await run(
      "document.getElementById('current-architecture').dataset.position",
    ),
    paused,
  );
  assert.deepEqual(
    await run(
      "[...document.querySelectorAll('.architecture-packet, .architecture-loop-packet')].map(p=>[p.getAttribute('cx'),p.getAttribute('cy')])",
    ),
    particles,
    "pause also freezes all flowing packets",
  );
  assert.deepEqual(
    await run(
      "[...document.querySelectorAll('.architecture-loop-step')].map(n=>n.style.getPropertyValue('--pulse'))",
    ),
    loopPulse,
    "pause freezes loop pulses as well as packets",
  );
  await run(
    "document.getElementById('architecture-scenario').value='recovery'; document.getElementById('architecture-scenario').dispatchEvent(new Event('change'))",
  );
  await seekArchitecture(2500);
  assert.match(
    await run(
      "document.querySelector('.architecture-loop[data-loop=slow] .architecture-loop-status').textContent",
    ),
    /已被快循环读取/,
  );
  await seekArchitecture(500);
  assert.doesNotMatch(
    await run(
      "document.querySelector('.architecture-loop[data-loop=slow] .architecture-loop-status').textContent",
    ),
    /已被快循环读取/,
    "rewinding does not leak later advice consumption",
  );
  await run(
    "document.getElementById('architecture-scenario').value='steer'; document.getElementById('architecture-scenario').dispatchEvent(new Event('change'))",
  );
  await seekArchitecture(4800);
  assert.equal(
    await run(
      "document.querySelectorAll('.architecture-loop[data-loop=slow] .architecture-loop-packet[data-rejected=true]').length",
    ),
    1,
  );
  assert.equal(
    await run(
      "document.querySelectorAll('.architecture-loop[data-loop=slow] .architecture-loop-step[data-stage=\"4\"][data-active=true]').length",
    ),
    0,
    "late result never reaches advice uptake",
  );
  for (const scenario of ["parallel", "recovery", "steer"]) {
    await run(
      `document.getElementById('architecture-scenario').value=${JSON.stringify(scenario)}; document.getElementById('architecture-scenario').dispatchEvent(new Event('change'))`,
    );
    const duration = await run(
      "Number(document.getElementById('architecture-cursor').max)",
    );
    await seekArchitecture(duration - 80);
    await run("document.getElementById('architecture-play').click()");
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(
      await run(
        "document.getElementById('current-architecture').dataset.playing",
      ),
      "false",
      "mechanism playback stops at its end",
    );
    assert.equal(
      await run(
        "document.querySelectorAll('.architecture-job[data-state=running]').length",
      ),
      0,
    );
    await run("document.getElementById('architecture-reset').click()");
    assert.equal(
      await run(
        "document.getElementById('current-architecture').dataset.position",
      ),
      "0",
    );
  }
  await run("document.getElementById('architecture-play').click()");
  await cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  // CDP updates the query before its DOM change event reaches the player.
  await run(
    "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
  assert.equal(
    await run(
      "document.getElementById('current-architecture').dataset.playing",
    ),
    "false",
  );
  await cdp("Emulation.setEmulatedMedia", { features: [] });
  await run(
    "document.getElementById('architecture-scenario').value='parallel'; document.getElementById('architecture-scenario').dispatchEvent(new Event('change'))",
  );
  await seekArchitecture(2500);
  assert.equal(
    await run("location.href"),
    url,
    "home entry opens the intended review",
  );
  const expected = await run("fetch('./data.json').then(r => r.json())");
  assert.equal(
    await run("document.getElementById('comparison-board').dataset.playing"),
    "false",
    "illustration starts paused, not masquerading as live telemetry",
  );
  assert.equal(
    await run("document.querySelectorAll('.comparison-loop').length"),
    2,
  );
  const evidenceIndex = expected.cases.findIndex(
    (item) => item.id === "rps-subscription-gap",
  );
  assert.equal(
    await run("document.getElementById('comparison-evidence').disabled"),
    evidenceIndex < 0,
    "absent private cases never get a fabricated link",
  );
  if (evidenceIndex >= 0) {
    await run("document.getElementById('comparison-evidence').click()");
    assert.equal(
      await run("document.getElementById('case-title').textContent"),
      expected.cases[evidenceIndex].title,
    );
  }
  for (const scenario of ["rps", "desktop"]) {
    await run(`document.getElementById('comparison-scenario').value=${JSON.stringify(scenario)};
      document.getElementById('comparison-scenario').dispatchEvent(new Event('change'))`);
    assert.equal(
      await run("document.getElementById('comparison-board').dataset.step"),
      "0",
    );
    for (let i = 1; i < 5; i++) {
      await run("document.getElementById('comparison-next').click()");
      assert.equal(
        await run("document.getElementById('comparison-board').dataset.step"),
        String(i),
      );
    }
    assert.equal(
      await run("document.getElementById('comparison-next').disabled"),
      true,
      "single-step stops at end instead of looping",
    );
    await run(
      "document.getElementById('comparison-prev').click(); document.getElementById('comparison-play').click()",
    );
    await new Promise((r) => setTimeout(r, 2800));
    assert.equal(
      await run("document.getElementById('comparison-board').dataset.playing"),
      "false",
      "automatic playback stops at last step",
    );
  }
  await run(
    "document.getElementById('comparison-reset').click(); document.getElementById('comparison-play').click(); document.getElementById('comparison-play').click()",
  );
  await new Promise((r) => setTimeout(r, 2800));
  assert.equal(
    await run("document.getElementById('comparison-board').dataset.step"),
    "0",
    "paused comparison must not advance in background",
  );
  await cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  assert.equal(
    await run(
      "getComputedStyle(document.querySelector('.comparison-node[data-active=true]'), '::before').animationName",
    ),
    "none",
  );
  await cdp("Emulation.setEmulatedMedia", { features: [] });
  await run(
    "document.getElementById('comparison-original').open=true; document.getElementById('joyvl-figure2').scrollIntoView()",
  );
  for (let i = 0; i < 100; i++) {
    if (await run("document.getElementById('joyvl-figure2').naturalWidth > 0"))
      break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(
    await run("document.getElementById('joyvl-figure2').naturalWidth"),
    1505,
    "verified original Figure 2 loads under the private-page CSP",
  );
  await run("document.getElementById('comparison-original').open=false");
  assert.equal(
    await run("document.querySelectorAll('#cases button').length"),
    expected.cases.length,
  );
  for (let i = 0; i < expected.cases.length; i++) {
    await run(`document.querySelectorAll('#cases button')[${i}].click()`);
    const item = expected.cases[i];
    assert.equal(
      await run("document.getElementById('case-title').textContent"),
      item.title,
    );
    assert.equal(
      await run("document.querySelectorAll('.bar').length"),
      item.requests.length,
    );
    for (let j = 0; j < item.requests.length; j++) {
      await run(`document.querySelectorAll('.bar')[${j}].click()`);
      const actual = await run(
        "JSON.parse(document.getElementById('raw').textContent)",
      );
      assert.deepEqual(
        actual,
        {
          request: item.requests[j].request,
          responses: item.requests[j].responses,
        },
        "raw request/response must match stored evidence exactly",
      );
      assert.equal(
        await run(
          "document.querySelectorAll('.bar[aria-pressed=true]').length",
        ),
        1,
      );
    }
    const timeline = rows(item);
    const notes = bottlenecks(item, timeline, timeline.length - 1);
    assert.equal(
      await run("document.querySelectorAll('#bottlenecks .bottleneck').length"),
      notes.length,
      "curated bottlenecks do not replace the raw requests or old cases",
    );
    for (const [n, note] of notes.entries()) {
      assert.notEqual(
        note.state,
        "unknown",
        "published annotations need exact evidence",
      );
      assert.equal(
        await run(
          `document.querySelectorAll('#bottlenecks .bottleneck')[${n}].querySelectorAll('button:disabled').length`,
        ),
        0,
        "all published card links identify retained records",
      );
      for (const [button, position] of [
        [0, note.start],
        [1, note.end],
      ]) {
        await run(
          `document.querySelectorAll('#bottlenecks .bottleneck')[${n}].querySelectorAll('button')[${button}].click()`,
        );
        assert.equal(
          await run("Number(document.getElementById('event-cursor').value)"),
          position,
          "a card jumps to exact evidence, not the nearest timestamp",
        );
        assert.equal(
          await run(
            `document.querySelectorAll('#bottlenecks .bottleneck')[${n}].dataset.state`,
          ),
          button === 0 && note.start < note.end ? "active" : "past",
        );
        const raw = await run("document.getElementById('raw').textContent");
        if (!raw) {
          assert.match(
            await run("document.getElementById('request-title').textContent"),
            /在当前游标之后/,
            "an already selected future request must remain hidden",
          );
          continue;
        }
        const actual = JSON.parse(raw);
        const pair = item.requests.find(
          (p) =>
            p.request.session === actual.request.session &&
            p.request.traceId === actual.request.traceId,
        );
        assert.deepEqual(
          actual.responses,
          visibleResponses(pair, timeline, position),
        );
      }
    }
    await run("document.getElementById('event-last').click()");
    const peak = concurrencyPeak(timeline);
    assert.equal(
      await run("document.getElementById('event-concurrent').disabled"),
      !peak || peak.requests.length < 2,
      "do not fabricate a parallel segment for an event-only/serial case",
    );
    if (peak && peak.requests.length > 1) {
      await run("document.getElementById('event-concurrent').click()");
      assert.equal(
        await run("Number(document.getElementById('event-cursor').value)"),
        peak.position,
      );
      const state = snapshot(timeline, peak.position);
      assert.equal(
        await run("document.querySelectorAll('.replay-job.running').length"),
        state.flatMap((s) => s.running).length,
        "all concurrent requests stay visible, not only the latest event",
      );
      assert.equal(
        await run(
          "document.querySelectorAll('.replay-lane[data-running=true]').length",
        ),
        state.filter((s) => s.running.length).length,
        "parallel lanes are highlighted together",
      );
      const nextState = snapshot(timeline, peak.position + 1);
      const continuing = state
        .flatMap((s) => s.running)
        .find((job) =>
          nextState
            .flatMap((s) => s.running)
            .some(
              (next) =>
                next.record.session === job.record.session &&
                next.record.traceId === job.record.traceId,
            ),
        );
      if (continuing) {
        const key = JSON.stringify([
          continuing.record.session,
          continuing.record.traceId,
        ]);
        await run(
          `window.reviewConcurrentNode = [...document.querySelectorAll('.replay-job')].find(n => n.dataset.key === ${JSON.stringify(key)}); document.getElementById('event-next').click()`,
        );
        assert.equal(
          await run(
            "window.reviewConcurrentNode?.isConnected && window.reviewConcurrentNode.classList.contains('running')",
          ),
          true,
          "another event must not replace the still-running request node",
        );
        await run("document.getElementById('event-concurrent').click()");
      }
      assert.equal(
        await run(
          "getComputedStyle(document.querySelector('.replay-job.running'), '::before').animationPlayState",
        ),
        "paused",
      );
      await run("document.getElementById('event-play').click()");
      assert.equal(
        await run(
          "getComputedStyle(document.querySelector('.replay-job.running'), '::before').animationPlayState",
        ),
        "running",
      );
      await run("document.getElementById('event-play').click()");
      await run("document.getElementById('event-concurrent').click()");
      const actual = await run(
        "JSON.parse(document.getElementById('raw').textContent)",
      );
      const pair = item.requests.find(
        (p) =>
          p.request.traceId === actual.request.traceId &&
          p.request.session === actual.request.session,
      );
      assert.deepEqual(
        actual.responses,
        visibleResponses(pair, timeline, peak.position),
        "pairing an interval must not expose future response bodies",
      );
      await cdp("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "reduce" }],
      });
      assert.equal(
        await run(
          "getComputedStyle(document.querySelector('.replay-job.running'), '::before').animationName",
        ),
        "none",
      );
      await cdp("Emulation.setEmulatedMedia", { features: [] });
      await run("document.getElementById('event-last').click()");
      assert.equal(
        await run("document.querySelectorAll('.replay-job.running').length"),
        0,
        "terminal receipts clear each in-flight badge",
      );
    }
    await run(
      "document.getElementById('event-filter').value='THIS_EVENT_DOES_NOT_EXIST'; document.getElementById('event-filter').dispatchEvent(new Event('input'))",
    );
    assert.equal(
      await run("document.querySelectorAll('#events details').length"),
      0,
    );
    await run(
      "document.getElementById('event-filter').value=''; document.getElementById('event-filter').dispatchEvent(new Event('input'))",
    );
    assert.equal(
      await run("document.querySelectorAll('#events details').length"),
      item.events.length,
    );
  }
  const concurrentCase = expected.cases.findIndex((c) => {
    const peak = concurrencyPeak(rows(c));
    return peak && peak.requests.length > 1;
  });
  if (concurrentCase >= 0)
    await run(
      `document.querySelectorAll('#cases button')[${concurrentCase}].click(); document.getElementById('event-concurrent').click()`,
    );
  for (const width of [375, 768, 1440]) {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: width < 500,
    });
    assert.ok(
      await run("document.documentElement.scrollWidth <= innerWidth + 1"),
      `responsive ${width}`,
    );
    assert.equal(
      await run(
        "document.getElementById('architecture-graph').getBoundingClientRect().width >= 1040",
      ),
      true,
      "small screens scroll the diagram rather than shrinking all labels",
    );
    assert.equal(
      await run(
        "[...document.querySelectorAll('.architecture-loop-scroll')].every(n => n.getBoundingClientRect().width <= innerWidth)",
      ),
      true,
      "loop strips keep overflow inside each card",
    );
    if (process.env.ANYDIVE_ARCHITECTURE_SCREENSHOT && width === 1440) {
      await run(
        "document.getElementById('current-architecture').scrollIntoView()",
      );
      const box = await run(
        "(() => {const r=document.querySelector('.architecture-map').getBoundingClientRect(), t=document.getElementById('architecture-loops').getBoundingClientRect(); return {x:r.x+scrollX,y:t.y+scrollY,width:r.width,height:r.bottom-t.top,scale:1};})()",
      );
      const shot = await cdp("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
        clip: box,
      });
      fs.writeFileSync(
        process.env.ANYDIVE_ARCHITECTURE_SCREENSHOT,
        Buffer.from(shot.data, "base64"),
      );
    }
    if (process.env.ANYDIVE_REVIEW_SCREENSHOT) {
      await run("document.getElementById('loop-comparison').scrollIntoView()");
      const shot = await cdp("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(
        `${process.env.ANYDIVE_REVIEW_SCREENSHOT}-${width}.png`,
        Buffer.from(shot.data, "base64"),
      );
    }
  }
  assert.equal(
    await run("window.reviewInjected === true"),
    false,
    "untrusted log text must not execute",
  );
  assert.equal(
    await run(
      "document.querySelectorAll('#input script,#output script,#sources script,#findings script,#bottlenecks script').length",
    ),
    0,
  );
  if (process.env.ANYDIVE_REVIEW_EXPORT === "1") {
    const candidates = expected.cases
      .map((item, index) => {
        const timeline = rows(item);
        const peak = concurrencyPeak(timeline);
        return {
          index,
          peak,
          duration: timeline.length
            ? video.plan(timeline, 8).duration
            : Infinity,
        };
      })
      .filter((item) => item.peak?.requests.length > 1)
      .sort((a, b) => a.duration - b.duration);
    assert.ok(
      candidates.length,
      "video smoke test needs a real concurrent case",
    );
    const chosen = candidates[0];
    await send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: directory,
    });
    await cdp("Page.bringToFront");
    await run(
      `document.querySelectorAll('#cases button')[${chosen.index}].click(); document.getElementById('event-speed').value='8';
      window.reviewVideoTracks=[];
      const originalCapture=HTMLCanvasElement.prototype.captureStream;
      HTMLCanvasElement.prototype.captureStream=function(...args){const stream=originalCapture.apply(this,args);window.reviewVideoTracks.push(...stream.getTracks());return stream;};`,
    );
    const waitFor = async (condition) => {
      for (let i = 0; i < 900; i++) {
        if (await run(condition)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw Error("Video browser check timed out");
    };
    await run("document.getElementById('event-export').click()");
    assert.equal(
      await run("document.getElementById('event-export').disabled"),
      true,
    );
    await run("document.getElementById('export-cancel').click()");
    await waitFor("!document.getElementById('event-export').disabled");
    assert.equal(
      await run(
        "document.getElementById('export-save').hidden && window.reviewVideoTracks.length > 0 && window.reviewVideoTracks.every(t=>t.readyState==='ended')",
      ),
      true,
      "cancel must release capture tracks without making a download",
    );
    await run("document.getElementById('event-export').click()");
    await waitFor("!document.getElementById('event-export').disabled");
    assert.equal(
      await run("document.getElementById('export-save').hidden"),
      false,
      "a successful recording exposes a local save link",
    );
    assert.equal(
      await run("window.reviewVideoTracks.every(t=>t.readyState==='ended')"),
      true,
      "successful export releases every track",
    );
    const filename = await run(
      "document.getElementById('export-save').download",
    );
    assert.ok(/^[\w.-]+\.(mp4|webm)$/.test(filename));
    const output = path.join(directory, filename);
    for (let i = 0; i < 100 && !fs.existsSync(output); i++)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(fs.statSync(output).size > 1000, "actual video file downloaded");
    const probe = spawnSync(
      process.env.ANYDIVE_FFPROBE || "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,codec_name,width,height:format=duration",
        "-of",
        "json",
        output,
      ],
      { encoding: "utf8" },
    );
    assert.equal(probe.status, 0, "ffprobe can read the actual container");
    const media = JSON.parse(probe.stdout);
    assert.equal(
      media.streams.length,
      1,
      "canvas video has no fabricated audio track",
    );
    assert.equal(media.streams[0].codec_type, "video");
    assert.equal(media.streams[0].width, 1920);
    assert.equal(media.streams[0].height, 1080);
    console.log(`PASS video: ${JSON.stringify(media)}`);
  }
  assert.equal(errors.length, 0, "no browser/network errors");
  for (const request of requests) {
    if (request.startsWith("data:")) continue;
    if (request.startsWith("blob:")) {
      assert.equal(new URL(request).origin, new URL(url).origin);
      continue;
    }
    const actual = new URL(request),
      allowed = new URL(url);
    assert.equal(actual.origin, allowed.origin, "no external network");
    assert.ok(
      actual.pathname.startsWith(allowed.pathname),
      "only private allowlisted resources",
    );
    assert.ok(
      [
        "",
        "review.js",
        "review-streams.js",
        "review-video.js",
        "review.css",
        "review-comparison.js",
        "review-comparison.css",
        "review-architecture.js",
        "review-architecture.css",
        "joyvl-figure2.png",
        "data.json",
      ].includes(actual.pathname.split("/").pop()),
    );
  }
  console.log(
    `PASS: ${expected.cases.length} evidence cases, current architecture with three dynamic scenarios and synchronized fast/slow closed loops, Figure 2 and two comparison scenarios, exact raw snapshots, concurrent lifetimes, focus without stopping lanes, pause/reduced motion, no future responses, timeline selection, event filters, responsive layout, inert text, same-origin isolation.`,
  );
}

verify()
  .then(
    () => {
      clearTimeout(deadline);
      child.kill("SIGTERM");
    },
    (error) => {
      console.error(error.stack || error.message);
      process.exitCode = 1;
      clearTimeout(deadline);
      child.kill("SIGTERM");
    },
  )
  .finally(() => {
    child.once("exit", () =>
      fs.rmSync(directory, { recursive: true, force: true }),
    );
  });
