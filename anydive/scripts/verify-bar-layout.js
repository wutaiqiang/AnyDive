// Node + a local Chromium executable. No Electron profile, credentials,
// microphone, desktop input or network service is used by this fixture.
// ANYDIVE_LAYOUT_BROWSER=/path/to/chromium node scripts/verify-bar-layout.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { BarBounds } = require("../app/bar-bounds");

const executable = process.env.ANYDIVE_LAYOUT_BROWSER;
if (!executable) throw Error("Set ANYDIVE_LAYOUT_BROWSER to a local Chromium.");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-layout-"));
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
  failPending(Error("Layout verification timed out"));
  child.kill("SIGKILL");
}, 45000);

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
  const viewport = (width, height) =>
    cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  await cdp("Page.enable");
  const { frameTree } = await cdp("Page.getFrameTree");
  const root = path.join(__dirname, "../app");
  const html = fs
    .readFileSync(path.join(root, "bar.html"), "utf8")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gu, "")
    .replace(
      /<link rel="stylesheet" href="([^"]+)"\s*\/>/gu,
      (_, file) =>
        "<style>" + fs.readFileSync(path.join(root, file), "utf8") + "</style>",
    );
  await viewport(398, 62);
  await cdp("Page.setDocumentContent", {
    frameId: frameTree.frame.id,
    html,
  });
  // Execute the production resize/observer code, not a second approximation.
  const source = fs.readFileSync(path.join(root, "bar.js"), "utf8");
  const start = source.indexOf('const panel = document.querySelector("main");');
  const end = source.indexOf("const voicePlayback =", start);
  assert(start >= 0 && end > start);
  await run(`
    const $ = id => document.getElementById(id);
    const requests = [];
    let immersive = false;
    const anydive = { send: (...args) => requests.push(args) };
    ${source.slice(start, end)}
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 180;
    canvas.getContext('2d').fillRect(0, 0, 320, 180);
    const camera = canvas.captureStream(1);
    $('cameraVideo').srcObject = camera;
    $('callStage').classList.add('live');
    $('callPanel').hidden = false;
    $('callGesturePrivacy').textContent = 'Synthetic camera privacy notice';
    $('cameraVideo').play();
    void 0;
  `);
  let bounds;
  let area = { x: 0, y: 0, width: 1280, height: 800 };
  const layout = new BarBounds();
  async function settle() {
    for (let i = 0; i < 12; i++) {
      const requested = await run(`frame().then(() => {
        resizeBar(); return requests.findLast(r => r[0] === "resize");
      })`);
      const next = layout.place(
        area,
        bounds,
        requested[1],
        requested[2],
        "mac",
        requested[4],
        requested[5],
      );
      const unchanged =
        bounds && next.width === bounds.width && next.height === bounds.height;
      bounds = next;
      await viewport(next.width, next.height);
      if (unchanged) {
        await run("frame()");
        return;
      }
    }
    throw Error("Bar viewport did not settle");
  }
  async function bottom(label) {
    await run("document.querySelector('main').scrollTop = 0; frame()");
    await cdp("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: bounds.width - 45,
      y: bounds.height - 100,
      deltaX: 0,
      deltaY: 10000,
    });
    // Chromium delivers wheel scrolling through the compositor, not directly
    // through scrollTop. Wait for it before checking that Save is reachable.
    await run("new Promise(resolve => setTimeout(resolve, 100))");
    const state = await run(`(async () => {
      const settings = $('settings');
      const main = document.querySelector('main');
      await frame();
      const rect = $('save').getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return {
        height: innerHeight, bottom: rect.bottom, top: rect.top,
        hit: !!hit?.closest('#save'),
        cameraLive: camera.getVideoTracks()[0].readyState === 'live' && $('cameraVideo').srcObject === camera,
        outer: main.scrollTop, inner: settings.scrollTop,
        maximum: main.scrollHeight - main.clientHeight,
        mainBottom: main.getBoundingClientRect().bottom,
      };
    })()`);
    assert(
      state.top >= 0 && state.bottom <= state.height,
      label + ": " + JSON.stringify(state),
    );
    assert(state.hit, label + ": Save must be hit-testable");
    assert(
      state.cameraLive,
      label + ": layout must preserve the camera stream",
    );
    assert(
      state.mainBottom <= state.height,
      label + ": main exceeds the viewport",
    );
    assert.equal(
      state.inner,
      0,
      label + ": settings must not be a nested scrollport",
    );
    assert(
      Math.abs(state.maximum - state.outer) <= 1,
      label + ": wheel must reach the end",
    );
    console.log(label + ": passed");
  }
  await settle();
  await run(`
    $('command').hidden = true;
    $('settings').hidden = false;
    $('connectionPage').hidden = false;
    $('pilotModels').hidden = false;
    $('pilotExtras').open = true;
    $('systemVoiceRow').hidden = false;
    $('settingsActions').hidden = false;
    $('callGesturePrivacy').textContent = 'Camera frames may be sent to the configured VLM. '.repeat(3);
    resizeBar(); void 0;
  `);
  await settle();
  await bottom("camera + expanded voice settings");
  area = { x: 0, y: 0, width: 350, height: 450 };
  await settle();
  await bottom("small work area");
  const voiceChoice = await run(`(async () => {
    $('speechVoice').focus();
    $('speechVoice').scrollIntoView({block: 'center'});
    await frame();
    const rect = $('speechVoice').getBoundingClientRect();
    return !!document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('#speechVoice');
  })()`);
  assert(
    voiceChoice,
    "voice chooser must be reachable above the sticky footer",
  );
  console.log("voice chooser focus and hit testing: passed");
  await run(`
    $('connectionPage').hidden = true;
    $('permissionPage').hidden = false;
    document.querySelector('main').scrollTop = 0;
    resizeBar(); void 0;
  `);
  await settle();
  await bottom("permissions tab with camera");
  await run(`$('callPanel').hidden = true; resizeBar(); void 0;`);
  await settle();
  await bottom("settings without call panel");
  await run(`
    $('settings').hidden = true;
    $('command').hidden = false;
    $('callPanel').hidden = false;
    resizeBar(); void 0;
  `);
  await settle();
  const restored = await run(`({
    visible: !$('callPanel').hidden,
    scroll: document.querySelector('main').scrollTop,
    settings: $('settings').hidden,
    live: camera.getVideoTracks()[0].readyState,
  })`);
  assert.deepEqual(restored, {
    visible: true,
    scroll: 0,
    settings: true,
    live: "live",
  });
  console.log("close settings restores call layout: passed");

  // Drive the production pointer handlers and feed their resize requests
  // through the same BarBounds calculation as the native window. Checking
  // CSS or a requested number alone cannot catch the old 670 px native cap.
  const resizeStart = source.indexOf("function resizeCall(width) {");
  const resizeEnd = source.indexOf("function setImmersive(", resizeStart);
  assert(resizeStart >= 0 && resizeEnd > resizeStart);
  await run(fs.readFileSync(path.join(root, "window-resize.js"), "utf8"));
  await run(fs.readFileSync(path.join(root, "orb-voice-meter.js"), "utf8"));
  await run(`
    let callOn = true, callWidth = 478;
    ${source.slice(resizeStart, resizeEnd)}
    document.documentElement.classList.add('inCall');
    panel.dataset.callWidth = String(callWidth);
    setPanelSize({ mode: 'call', width: 700, height: 500 });
    void 0;
  `);
  area = { x: 0, y: 0, width: 1920, height: 1080 };
  await settle();
  async function drag(id, dx, dy) {
    const point = await run(`(() => {
      const r = $('${id}').getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    assert(
      await run(
        `document.elementFromPoint(${point.x}, ${point.y})?.id === '${id}'`,
      ),
      id + " must be hit-testable",
    );
    await cdp("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...point,
      buttons: 0,
    });
    await cdp("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...point,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await cdp("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: point.x + dx,
      y: point.y + dy,
      button: "left",
      buttons: 1,
    });
    await cdp("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: point.x + dx,
      y: point.y + dy,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await settle();
  }
  // A default call keeps its own footprint while live captions/replies and
  // participant rows change. Real camera DOMRects, not just IPC values.
  await run(`callHeight = 0; resizeBar(); void 0;`);
  await settle();
  assert.equal(bounds.height, 560);
  const stable = await run(`(() => {
    const r = $('callStage').getBoundingClientRect();
    return {x:r.x,y:r.y,width:r.width,height:r.height};
  })()`);
  const requestCount = await run("requests.length");
  for (let i = 0; i < 8; i++) {
    await run(`
      $('captions').hidden = ${i % 3 === 0};
      $('draft').textContent = 'Caption '.repeat(${i * 30});
      $('response').hidden = ${i % 2 === 0};
      $('answer').textContent = 'Reply '.repeat(${i * 40});
      $('translation').hidden = false;
      $('translationText').textContent = 'Translation '.repeat(${i * 10});
      $('callParticipants').hidden = ${i % 2 === 0};
      $('callParticipants').textContent = 'Owner / Guest '.repeat(${i});
      resizeBar(); void 0;
    `);
    await settle();
    assert.equal(bounds.height, 560);
    assert.deepEqual(
      await run(`(() => {
      const r = $('callStage').getBoundingClientRect();
      return {x:r.x,y:r.y,width:r.width,height:r.height};
    })()`),
      stable,
      "streaming text must not zoom/move the preview",
    );
  }
  assert.equal(
    await run("requests.length"),
    requestCount,
    "unchanged geometry must not flood native resize IPC",
  );
  await run(`
    for (const id of ['captions','response','translation','callParticipants']) $(id).hidden = true;
    setPanelSize({mode:'call',width:700,height:500}); void 0;
  `);
  await settle();
  console.log(
    "streaming call text: stable preview and deduplicated native sizing: passed",
  );
  await drag("barResizeHeight", 0, 360);
  assert.equal(bounds.height, 860);
  assert.equal(bounds.width, 700);
  const tallStage = await run(`$('callStage').getBoundingClientRect().height`);
  await drag("barResizeHeight", 0, -460);
  assert.equal(bounds.height, 400);
  const shortStage = await run(`$('callStage').getBoundingClientRect().height`);
  assert(
    tallStage - shortStage > 400,
    "camera stage must follow the independent height",
  );
  await drag("barResizeWidth", 200, 0);
  assert.equal(bounds.width, 1100);
  assert.equal(bounds.height, 400);
  await drag("barResizeWidth", -320, 0);
  assert.equal(bounds.width, 460);
  assert.equal(bounds.height, 400);
  // The call's own corner supports vertical-only movement too.
  await drag("callResize", 0, 20);
  assert.equal(bounds.width, 460);
  assert.equal(bounds.height, 420);
  assert(
    await run(
      `camera.getVideoTracks()[0].readyState === 'live' && $('cameraVideo').srcObject === camera`,
    ),
  );
  console.log(
    "real pointer resize: call width/height grow and shrink independently: passed",
  );

  await run(`
    callOn = false;
    $('callPanel').hidden = true;
    document.documentElement.classList.remove('inCall');
    panel.dataset.callWidth = '';
    setPanelSize({ mode: 'bar', width: 650, height: 300 });
    void 0;
  `);
  await settle();
  await drag("barResizeWidth", 125, 0);
  assert.equal(bounds.width, 900);
  assert.equal(bounds.height, 300);
  await drag("barResizeHeight", 0, 500);
  assert.equal(bounds.height, 800);
  assert.equal(bounds.width, 900);
  await drag("barResizeHeight", 0, -580);
  assert.equal(bounds.height, 220);
  await drag("barResizeWidth", -250, 0);
  assert.equal(bounds.width, Math.max(400, await run("minimumWidth()")));
  assert.equal(bounds.height, 220);
  console.log(
    "real pointer resize: text panel width/height grow and shrink independently: passed",
  );

  // Production saved-file renderer plus real settings/resize layout. Long
  // uninterrupted path components must wrap, never become one-glyph columns.
  const recordStart = source.indexOf("function caseRecordingState(value) {");
  const recordEnd = source.indexOf("function demoRecorder()", recordStart);
  assert(recordStart >= 0 && recordEnd > recordStart);
  await run(`let caseRecordTimer; ${source.slice(recordStart, recordEnd)}`);
  for (const width of [400, 600, 900]) {
    for (const settingsOpen of [false, true]) {
      await run(`
        $('caseRecordingPanel').hidden = false;
        $('settings').hidden = ${!settingsOpen};
        $('command').hidden = ${settingsOpen};
        setPanelSize({mode:'bar',width:${width},height:700});
        caseRecordingState({phase:'saved',mime:'video/mp4',
          file:'/Users/test/Movies/内测录屏/' + 'a'.repeat(220) + '-新闻任务.mp4'});
        document.querySelector('main').scrollTop = 0;
        void 0;
      `);
      await settle();
      const state = await run(`(() => {
        const panel = $('caseRecordingPanel');
        const status = $('caseRecordState');
        const r = status.getBoundingClientRect();
        const controls = ['caseRecordProfile','caseRecord','caseRecordReveal']
          .map(id => $(id).getBoundingClientRect());
        return {
          panelWidth:panel.clientWidth, width:r.width, height:r.height,
          clientWidth:status.clientWidth, scrollWidth:status.scrollWidth,
          panelOverflow:panel.scrollWidth - panel.clientWidth,
          below: controls.every(c=>c.bottom <= r.top + 1),
          file:status.textContent,
          reveal:!$('caseRecordReveal').hidden,
          buttons:controls.every(c=>c.width>0 && c.left>=0 && c.right<=innerWidth),
          lines:r.height/parseFloat(getComputedStyle(status).lineHeight),
        };
      })()`);
      const label = `saved MP4, width ${width}, settings ${settingsOpen}`;
      assert(
        state.width >= state.panelWidth - 24,
        label + ": status must own a row",
      );
      assert(
        state.scrollWidth <= state.clientWidth + 1,
        label + ": no horizontal overflow",
      );
      assert(state.panelOverflow <= 1, label + ": panel fits");
      assert(
        state.below && state.buttons && state.reveal,
        label + ": controls remain reachable",
      );
      assert(
        state.lines >= 2 && state.height <= 70,
        label + ": bounded wrapping",
      );
      assert(
        state.file.endsWith("-新闻任务.mp4"),
        label + ": full path retained",
      );
      console.log(label + ": passed");
    }
  }

  // Use the actual question renderer and CSS. Native orb expansion/restoration
  // is covered separately by BarPresentation; here exercise real hit testing
  // and the IPC payload, including a superseded and a double-clicked option.
  const questionStart = source.indexOf("function questionCard(data) {");
  const questionEnd = source.indexOf("let listeningMessage =", questionStart);
  assert(questionStart >= 0 && questionEnd > questionStart);
  await run(`
    let voice = false, waiting = false, activeQuestion;
    const tr = text => text;
    const refresh = () => resizeBar();
    ${source.slice(questionStart, questionEnd)}
    $('settings').hidden = true;
    $('caseRecordingPanel').hidden = true;
    $('command').hidden = false;
    setPanelSize({mode:'bar',width:400,height:400});
    questionCard({id:'recipient-1',question:'请选择新闻的收件人',
      options:['董帅 复旦&sii','OpenSkyDive','一个很长的群聊名称'.repeat(8)]});
    const oldOption = $('clarifyOptions').children[0];
    void 0;
  `);
  await settle();
  const choice = await run(`(() => {
    const buttons = [...$('clarifyOptions').children];
    const first = buttons[0].getBoundingClientRect();
    const panel = $('clarify').getBoundingClientRect();
    return {
      x:first.x + first.width/2, y:first.y + first.height/2,
      visible:!$('clarify').hidden && first.height>0 && first.bottom<=innerHeight,
      fits:buttons.every(b=>{
        const r=b.getBoundingClientRect();
        return r.left>=panel.left && r.right<=panel.right;
      }),
      wrapped:buttons[2].getBoundingClientRect().height>first.height,
    };
  })()`);
  assert(
    choice.visible && choice.fits && choice.wrapped,
    JSON.stringify(choice),
  );
  assert(
    await run(
      `document.elementFromPoint(${choice.x},${choice.y}) === oldOption`,
    ),
  );
  for (const type of ["mousePressed", "mouseReleased"])
    await cdp("Input.dispatchMouseEvent", {
      type,
      x: choice.x,
      y: choice.y,
      button: "left",
      clickCount: 1,
      buttons: type === "mousePressed" ? 1 : 0,
    });
  await run("oldOption.onclick(); void 0;");
  assert.deepEqual(await run("requests.filter(r=>r[0]==='command')"), [
    ["command", "董帅 复旦&sii", "recipient-1", "choice"],
  ]);
  await run(`
    questionCard({id:'recipient-2',question:'请选择新的收件人',options:['新联系人']});
    oldOption.disabled = false;
    oldOption.onclick();
    $('clarifyOptions').children[0].click();
    questionCard(null);
    void 0;
  `);
  assert.deepEqual(await run("requests.filter(r=>r[0]==='command')"), [
    ["command", "董帅 复旦&sii", "recipient-1", "choice"],
    ["command", "新联系人", "recipient-2", "choice"],
  ]);
  assert(await run("$('clarify').hidden && !waiting && !activeQuestion"));
  assert(await run("camera.getVideoTracks()[0].readyState === 'live'"));
  console.log(
    "text question: wrapped clickable choices, single dispatch and stale-choice rejection: passed",
  );
}
verify()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    clearTimeout(deadline);
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode) resolve();
      else child.once("exit", resolve);
    });
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  });
