// Real Chromium verification of the static explanation page, not Mac acceptance.
// No media devices, model calls, credentials or Electron runtime are used.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");

const executable = process.env.ANYDIVE_LAYOUT_BROWSER;
if (!executable) throw Error("Set ANYDIVE_LAYOUT_BROWSER to a local Chromium.");
const url =
  process.env.ANYDIVE_FLOW_URL ||
  pathToFileURL(path.join(__dirname, "../docs/information-flow/index.html"))
    .href;
const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), "anydive-flow-browser-"),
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
const deadline = setTimeout(() => {
  fail(Error("Information-flow verification timed out"));
  child.kill("SIGKILL");
}, 65000);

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
    if (result.exceptionDetails)
      throw Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text,
      );
    return result.result.value;
  };
  const waitForReady = async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        if (await run("document.documentElement?.dataset.flowReady === 'true'"))
          return;
      } catch (error) {
        if (!/context|navigat/i.test(error.message)) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error("Page did not become ready");
  };
  const click = (id) =>
    run(
      `document.getElementById(${JSON.stringify(id)}).dispatchEvent(new MouseEvent('click', {bubbles:true}))`,
    );
  const seek = (value) =>
    run(
      `document.getElementById('seek').value=${value}; document.getElementById('seek').dispatchEvent(new Event('input'));`,
    );
  const pause = () =>
    run(
      `if(document.getElementById('play').textContent === '暂停') document.getElementById('play').click()`,
    );
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Network.enable");
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 1512,
    height: 1100,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp("Page.navigate", { url });
  await waitForReady();
  await pause();
  await run(
    "document.getElementById('loop').checked=false; document.getElementById('topology-details').open=true;",
  );
  assert.equal(
    await run("document.querySelectorAll('#scenario option').length"),
    8,
  );
  assert.equal(await run("document.querySelectorAll('.node').length"), 29);
  const scenes = await run(
    "[...document.querySelectorAll('#scenario option')].map(o=>o.value)",
  );
  for (const scene of scenes) {
    await run(
      `document.getElementById('scenario').value=${JSON.stringify(scene)}; document.getElementById('scenario').dispatchEvent(new Event('change'));`,
    );
    await pause();
    for (const value of [0, 230, 510, 790, 1000]) {
      await seek(value);
      const state = await run(
        `({title:document.getElementById('event-title').textContent, active:document.querySelectorAll('.node.active').length, links:document.querySelectorAll('#detail-sources a').length, phase:document.getElementById('event-phase').textContent, tracks:document.querySelectorAll('.timeline-row').length})`,
      );
      assert.ok(
        state.title &&
          state.active &&
          state.links &&
          state.phase &&
          state.tracks,
        `${scene} at ${value}`,
      );
    }
    assert.equal(await run("document.getElementById('step').disabled"), true);
    assert.equal(
      await run("document.getElementById('case-scene').dataset.scenario"),
      scene,
    );
    assert.ok(
      await run("document.getElementById('case-art').children.length > 0"),
      `${scene} has an actual scene, not just labels`,
    );
  }
  const choose = async (scene) => {
    await run(
      `document.getElementById('scenario').value=${JSON.stringify(scene)}; document.getElementById('scenario').dispatchEvent(new Event('change'));`,
    );
    await pause();
  };
  // Assert visible effects and deterministic scrubbing, not only stage labels.
  await choose("click");
  await seek(310);
  const startCursor = await run(
    "Number(document.getElementById('case-cursor').dataset.x)",
  );
  await seek(550);
  assert.ok(
    await run(
      `Number(document.getElementById('case-cursor').dataset.x) < ${startCursor}-100`,
    ),
    "Cursor actually moves toward target",
  );
  await seek(710);
  assert.equal(
    await run("document.getElementById('case-scene').dataset.page"),
    "target-article",
  );
  await click("case-miss");
  await pause();
  await seek(720);
  assert.equal(
    await run("document.getElementById('case-scene').dataset.page"),
    "wrong-article",
  );
  await seek(880);
  assert.equal(
    await run("document.getElementById('case-scene').dataset.page"),
    "target-article",
  );
  await click("case-interrupt");
  await pause();
  assert.equal(
    await run("document.getElementById('scenario').value"),
    "interrupt",
  );
  await seek(312);
  assert.equal(
    await run("document.getElementById('case-volume').dataset.volume"),
    "0.22",
  );
  await seek(562);
  assert.equal(
    await run("document.getElementById('case-volume').dataset.volume"),
    "0",
  );
  assert.match(
    await run("document.getElementById('case-revision').textContent"),
    /13/,
  );
  await choose("watch");
  await seek(810);
  const firstPose = await run(
    "document.getElementById('case-scene').dataset.pose",
  );
  assert.equal(
    await run("document.getElementById('case-scene').dataset.verdictCount"),
    "1",
  );
  await click("case-round");
  await pause();
  await seek(810);
  assert.notEqual(
    await run("document.getElementById('case-scene').dataset.pose"),
    firstPose,
  );
  assert.match(
    await run("document.getElementById('case-input').textContent"),
    /没有新的文字/,
  );
  assert.equal(
    JSON.parse(await run("document.getElementById('case-packet').textContent"))
      .input.newUserCommand,
    false,
  );
  await choose("mark");
  await seek(620);
  const frozen = await run(
    "document.getElementById('case-owner-avatar').getAttribute('transform')",
  );
  await seek(900);
  assert.equal(
    await run(
      "document.getElementById('case-owner-avatar').getAttribute('transform')",
    ),
    frozen,
  );
  assert.equal(
    await run("document.getElementById('case-scene').dataset.mark"),
    "visible",
  );
  await seek(1000);
  assert.equal(
    await run("document.getElementById('case-scene').dataset.mark"),
    "absent",
  );
  await choose("draw");
  await seek(700);
  const halfway = await run(
    "Number(document.getElementById('case-scene').dataset.drawnStrokes)",
  );
  assert.ok(halfway > 0);
  await seek(1000);
  assert.ok(
    await run(
      `Number(document.getElementById('case-scene').dataset.drawnStrokes) > ${halfway}`,
    ),
  );
  await run(
    "window.scrollTo(0,document.querySelector('.case-player').offsetTop-90)",
  );
  const drawingShot = await cdp("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(
    "/tmp/anydive-information-flow-drawing.png",
    Buffer.from(drawingShot.data, "base64"),
  );
  await seek(700);
  assert.equal(
    await run(
      "Number(document.getElementById('case-scene').dataset.drawnStrokes)",
    ),
    halfway,
  );
  await click("case-clear");
  assert.equal(
    await run("document.getElementById('case-scene').dataset.drawnStrokes"),
    "0",
  );
  await choose("text");
  await seek(1000);
  assert.equal(
    await run("document.getElementById('case-volume').dataset.volume"),
    "0",
  );
  assert.match(
    await run("document.getElementById('case-output').textContent"),
    /示例新闻/,
  );
  await choose("translation");
  await seek(400);
  assert.equal(
    await run(
      "document.querySelectorAll('.case-request[data-state=独立运行]').length",
    ),
    2,
  );
  await seek(650);
  assert.match(
    await run("document.getElementById('case-translated-caption').textContent"),
    /欢迎收看/,
  );
  await run(
    "document.getElementById('case-seek').value=300; document.getElementById('case-seek').dispatchEvent(new Event('input'));",
  );
  assert.equal(
    await run("document.getElementById('seek').value"),
    "300",
    "Both seek controls share one clock",
  );
  await run(
    "document.getElementById('scenario').value='parallel'; document.getElementById('scenario').dispatchEvent(new Event('change'));",
  );
  await pause();
  await seek(450);
  assert.equal(
    await run(
      "[...document.querySelectorAll('.timeline-status')].filter(x=>x.textContent==='运行中').length",
    ),
    3,
    "Configured crop requests should be shown concurrently",
  );
  await click("node-ground");
  assert.equal(
    await run("document.getElementById('detail-title').textContent"),
    "Grounding",
  );
  assert.match(
    await run("document.getElementById('detail-fields').textContent"),
    /默认 refine/,
  );
  await click("step");
  assert.equal(
    await run("document.getElementById('play').textContent"),
    "播放",
  );
  await click("node-harness");
  assert.match(
    await run("document.getElementById('detail-fields').textContent"),
    /非|标签/,
  );

  // All source links point at real checked-out files, never a floating branch.
  const sources = await run(
    `(() => { const list=[]; for (const item of document.querySelectorAll('.node')) { item.dispatchEvent(new MouseEvent('click')); list.push(...[...document.querySelectorAll('#detail-sources a')].map(x=>x.href)); } return [...new Set(list)]; })()`,
  );
  for (const source of sources) {
    assert.match(
      source,
      /\/5bebdec8c978f4314a36f8a519e5e2ea5551dddf\/anydive\/app\//,
    );
    const file = source.split("/anydive/")[1];
    assert.ok(fs.existsSync(path.join(__dirname, "..", file)), file);
  }

  await seek(0);
  await click("play");
  await run("new Promise(resolve=>setTimeout(resolve,180))");
  assert.ok(await run("Number(document.getElementById('seek').value)>0"));
  await pause();
  const pausedPosition = await run("document.getElementById('seek').value");
  const pausedArt = await run("document.getElementById('case-art').innerHTML");
  await run("new Promise(resolve=>setTimeout(resolve,140))");
  assert.equal(
    await run("document.getElementById('seek').value"),
    pausedPosition,
  );
  assert.equal(
    await run("document.getElementById('case-art').innerHTML"),
    pausedArt,
    "Pause also freezes the scene, not only the timeline",
  );
  await seek(997);
  await click("play");
  await run("new Promise(resolve=>setTimeout(resolve,220))");
  assert.equal(await run("document.getElementById('seek').value"), "1000");
  assert.equal(
    await run("document.getElementById('play').textContent"),
    "重播",
  );
  await run("document.getElementById('loop').checked=true");
  await seek(998);
  await click("play");
  await run("new Promise(resolve=>setTimeout(resolve,200))");
  assert.ok(
    await run("Number(document.getElementById('seek').value)<100"),
    "Loop restarts the shared case clock",
  );
  assert.equal(
    await run("document.getElementById('play').textContent"),
    "暂停",
  );
  await pause();
  await run("document.getElementById('loop').checked=false");
  await run(
    "document.getElementById('speed').value='1.6'; document.getElementById('speed').dispatchEvent(new Event('change'));",
  );
  await click("reset");
  await pause();
  assert.ok(Number(await run("document.getElementById('seek').value")) < 100);
  await click("future-tab");
  assert.equal(
    await run("document.getElementById('current-view').hidden"),
    true,
  );
  assert.equal(
    await run("document.getElementById('future-view').hidden"),
    false,
  );
  await run(
    "document.getElementById('future-tab').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}))",
  );
  assert.equal(
    await run(
      "document.getElementById('current-tab').getAttribute('aria-selected')",
    ),
    "true",
  );

  // No node's text should collide with or run outside its visual card.
  const overflows = await run(
    `(() => {const result=[]; for(const node of document.querySelectorAll('.node')){const rect=node.querySelector('rect').getBBox(); for(const text of node.querySelectorAll('text')){const b=text.getBBox(); if(b.x+b.width>rect.x+rect.width-5 || b.y+b.height>rect.y+rect.height-3)result.push({node:node.id,text:text.textContent,width:b.width});}}return result;})()`,
  );
  assert.deepEqual(overflows, [], "Diagram node text must fit");
  await run(
    "document.getElementById('scenario').value='parallel'; document.getElementById('scenario').dispatchEvent(new Event('change'));",
  );
  await pause();
  await seek(460);
  await run(
    "window.scrollTo(0,document.querySelector('.case-player').offsetTop-90)",
  );
  const desktop = await cdp("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(
    "/tmp/anydive-information-flow-desktop.png",
    Buffer.from(desktop.data, "base64"),
  );
  for (const width of [768, 390]) {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height: 844,
      deviceScaleFactor: 1,
      mobile: false,
    });
    assert.equal(
      await run("document.documentElement.scrollWidth <= innerWidth+1"),
      true,
      `No document overflow at ${width}`,
    );
    const diagram = await run(
      "({scroll:document.querySelector('.diagram-scroll').scrollWidth,visible:document.querySelector('.diagram-scroll').clientWidth})",
    );
    assert.ok(
      diagram.scroll > diagram.visible,
      "Small screens keep diagram scrollable, not clipped",
    );
  }
  const mobile = await cdp("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(
    "/tmp/anydive-information-flow-mobile.png",
    Buffer.from(mobile.data, "base64"),
  );
  await cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await cdp("Page.reload", { ignoreCache: true });
  await waitForReady();
  assert.equal(
    await run("document.getElementById('play').textContent"),
    "播放",
  );
  assert.equal(
    await run(
      "document.querySelectorAll('#particles circle[visibility=visible]').length",
    ),
    0,
  );
  assert.deepEqual(errors, [], "No runtime / network errors");
  const permitted = new URL(url);
  for (const request of requests) {
    if (request.startsWith("data:")) continue;
    const actual = new URL(request);
    assert.equal(actual.origin, permitted.origin, "No external requests");
    assert.ok(
      ["index.html", "style.css", "flow.js", "case-player.js", ""].includes(
        actual.pathname.split("/").pop(),
      ),
      request,
    );
  }
  console.log(
    `PASS: 8 visual cases, cursor/click/recovery, duck/cancel, pose-driven rounds, frozen marker/TTL, stroke animation/clear, text-only/translation, shared clock, architecture, responsive layout, reduced motion, network isolation (${new Set(requests).size} resources).`,
  );
}

verify()
  .then(
    () => {
      clearTimeout(deadline);
      child.kill("SIGTERM");
    },
    (error) => {
      console.error(error);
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
