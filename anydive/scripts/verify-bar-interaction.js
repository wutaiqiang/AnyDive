// Node + a local Chromium executable. No Electron profile, credentials,
// microphone, desktop input or network service is used by this fixture.
// ANYDIVE_LAYOUT_BROWSER=/path/to/chromium node scripts/verify-bar-layout.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { BarBounds } = require("../app/bar-bounds");
const { geometry: orbGeometry } = require("../app/orb-composer");

const executable = process.env.ANYDIVE_LAYOUT_BROWSER;
if (!executable) throw Error("Set ANYDIVE_LAYOUT_BROWSER to a local Chromium.");
const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), "anydive-interaction-"),
);
const child = spawn(
  executable,
  [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--autoplay-policy=no-user-gesture-required",
    "--no-first-run",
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
      replMode: true,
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
  const root = path.join(__dirname, "../app");
  const original = fs.readFileSync(path.join(root, "bar.html"), "utf8");
  const html = original
    .replaceAll(
      'src="../assets/icon.svg"',
      'src="data:image/svg+xml;base64,' +
        fs
          .readFileSync(path.join(root, "../assets/icon.svg"))
          .toString("base64") +
        '"',
    )
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gu, "")
    .replace(
      /<link rel="stylesheet" href="([^"]+)"\s*\/>/gu,
      (_, file) =>
        "<style>" + fs.readFileSync(path.join(root, file), "utf8") + "</style>",
    );
  await cdp("Page.enable");
  const { frameTree } = await cdp("Page.getFrameTree");
  await viewport(478, 670);
  await cdp("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
  await run(`
    const requests = [], handlers = {}, errors = [];
    const profiles = { supported: true, enrolled: true, ownerName: '测试主人', guests: [{id: 'profile-test', name: '测试来宾'}], allowGuests: true };
    const storage = new Map();
    Object.defineProperty(window, "sessionStorage", {value: {getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k)}});
    const anydive = {
      on: (name, fn) => { handlers[name] = fn; },
      send: (...args) => requests.push(args),
      invoke: async (name, value) => {
        requests.push(['invoke', name, value]);
        if (name === 'settings') return new Promise(() => {});
        if (name === 'speakerProfiles') {
          if (value?.action === 'owner') profiles.ownerName = value.name;
          if (value?.action === 'guests') profiles.allowGuests = value.enabled;
          if (value?.action === 'rename') profiles.guests.find(p => p.id === value.id).name = value.name;
          if (value?.action === 'remove') profiles.guests = profiles.guests.filter(p => p.id !== value.id);
          return structuredClone(profiles);
        }
        if (name === 'permissions') return { input: true, screen: true, mic: true, speech: true };
        if (name === 'history') return { sessions: [] };
        if (name === 'replyAudio') return value;
        if (name === 'pinPanel') return value;
        if (name === 'systemVoices') return [];
        if (name === 'diagnostics') return {};
        if (name === 'cameraPip') return value;
        if (name === 'cameraFrame') return true;
        if (name === 'effectRecovery') return [];
        throw Error('Unexpected IPC: ' + name);
      }
    };
    window.addEventListener('error', event => errors.push(event.message));
    window.addEventListener('unhandledrejection', event => errors.push(String(event.reason)));
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    void 0;
  `);
  for (const match of original.matchAll(/<script src="([^"]+)"><\/script>/gu)) {
    await run(fs.readFileSync(path.join(root, match[1]), "utf8"));
  }
  await run(`
    prefs = {
      platform: 'darwin', provider: 'api', onboarded: true, locale: 'zh-CN', language: 'zh-CN',
      languages: [{id: 'zh-CN', label: 'Chinese'}], models: {api: 'fixture'}, defaults: {deepseek: 'fixture'},
      credentials: {api: {saved: false}}, liveModels: {}, speechModels: {transcription: [], realtime: []},
      pilot: {}, performance: [], shortcut: 'Ctrl + Space', version: 'fixture',
      replyControl: true, speakReplies: true, vision: true, dryRun: true,
    };
    setUiLanguage('zh-CN'); applyLanguage(prefs);
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
    canvas.getContext('2d').fillRect(0, 0, 320, 180);
    const camera = canvas.captureStream(1);
    cameraStream = camera; $('cameraVideo').srcObject = camera; await $('cameraVideo').play();
    voice = true; callOn = true; cameraOn = true; callAssist = true;
    showCall(); refresh(); await frame();
    void 0;
  `);
  async function checkCall(label) {
    const state = await run(`(() => {
      const visible = e => !e.hidden && e.getClientRects().length > 0;
      return {
        top: [...$('command').querySelectorAll('button')].filter(visible).map(e => e.id),
        toolbar: ['replyAudio','modeBadge','gear','pinPanel','gameButton','quit'].every(id => $(id).parentElement === $('callControls')),
        removed: !$('callGestureToggle') && !$('callArtToggle'),
        cameraLive: camera.getVideoTracks()[0].readyState === 'live' && cameraStream === camera,
        duplicate: ['replyAudio','modeBadge','gear','quit'].some(id => document.querySelectorAll('#' + id).length !== 1),
        settingsLabel: !$('gearLabel').hidden && $('gearLabel').textContent === '设置',
        collapseLabel: $('callCollapse').querySelector('span').textContent === '收起' && $('callCollapse').title.includes('通话和相机继续工作'),
      };
    })()`);
    assert.deepEqual(state.top, ["go"], label + JSON.stringify(state));
    assert(
      state.toolbar &&
        state.removed &&
        state.cameraLive &&
        !state.duplicate &&
        state.settingsLabel &&
        state.collapseLabel,
      label,
    );
    console.log(label + ": passed");
  }
  await checkCall(
    "full renderer: one text composer, one toolbar, preserved camera",
  );
  const orientation = await run(`(() => {
    const before = cameraStream;
    const markerWasHidden=$('callLocation').hidden; $('callLocation').hidden=false;
    $('callLocationImage').removeAttribute('hidden');
    cameraMirrored=false; showCall();
    const normal=[getComputedStyle($('cameraVideo')).transform,getComputedStyle($('callLocationImage')).transform];
    cameraMirrored=true; showCall();
    const mirror=[getComputedStyle($('cameraVideo')).transform,getComputedStyle($('callLocationImage')).transform];
    cameraMirrored=false; showCall(); $('callLocation').hidden=markerWasHidden;
    return {normal,mirror,preserved:cameraStream===before};
  })()`);
  assert.deepEqual(orientation.normal, ["none", "none"]);
  assert.deepEqual(orientation.mirror, [
    "matrix(-1, 0, 0, 1, 0, 0)",
    "matrix(-1, 0, 0, 1, 0, 0)",
  ]);
  assert(orientation.preserved);
  console.log(
    "camera orientation: preview and marker transform together without restarting stream",
  );
  const rawPixels = await run(`await (async () => {
    const paint=canvas.getContext('2d');
    paint.fillStyle='rgb(230,20,20)'; paint.fillRect(0,0,160,180);
    paint.fillStyle='rgb(20,20,230)'; paint.fillRect(160,0,160,180);
    camera.getVideoTracks()[0].requestFrame?.();
    await new Promise(r=>setTimeout(r,250));
    const sample=async () => {
      const url=await cameraSampler.encode();
      const im=new Image(); await new Promise((resolve,reject)=>{ im.onload=resolve; im.onerror=reject; im.src=url; });
      const c=document.createElement('canvas'); c.width=im.width; c.height=im.height;
      const ctx=c.getContext('2d'); ctx.drawImage(im,0,0);
      return [Array.from(ctx.getImageData(Math.floor(im.width/4),Math.floor(im.height/2),1,1).data), Array.from(ctx.getImageData(Math.floor(im.width*3/4),Math.floor(im.height/2),1,1).data)];
    };
    cameraMirrored=false; showCall(); const normal=await sample();
    cameraMirrored=true; showCall(); const mirrored=await sample();
    cameraMirrored=false; showCall();
    return {normal,mirrored};
  })()`);
  for (const pair of [rawPixels.normal, rawPixels.mirrored]) {
    assert(
      pair[0][0] > pair[0][2] + 100,
      "raw model image keeps red on the left",
    );
    assert(
      pair[1][2] > pair[1][0] + 100,
      "raw model image keeps blue on the right",
    );
  }
  assert.deepEqual(rawPixels.normal, rawPixels.mirrored);
  console.log(
    "asymmetric live camera pixels are identical for the model with preview mirror on/off: passed",
  );
  async function verifyNativeSpeech() {
    await viewport(478, 670);
    await run(`
      callOn=false; prefs.platform='darwin'; prefs.deepseekRealtime=true;
      prefs.appleSpeech=true; prefs.localSpeech={asr:'sensevoice',tts:'melo'};
      prefs.pilotVision={host:'direct',model:'deepseek-flash'};
      prefs.credentials.deepseek={baseUrl:'https://api.deepseek.com',saved:false};
      prefs.pilotPresets={direct:{models:['deepseek-flash'],base:'https://api.deepseek.com'}};
      prefs.pilotAccounts=[]; prefs.gatewayVoices=[];
      const previousInvoke=anydive.invoke; const speechRequests=[];
      anydive.invoke=async (name,value)=>{
        speechRequests.push([name,value]);
        if(name==='systemVoices')return [{name:'Tingting',locale:'zh-CN'}, {name:'Samantha',locale:'en-US'}];
        if(name==='previewVoice')return;
        if(name==='experimentalSpeechInstall') {
          if(value.action==='status')return {state:'idle',revision:0};
          if(value.action==='install')return value.mode==='asr' ? {asrPython:'/managed/python',asrModel:'/managed/asr'} : value.mode==='qwen3-asr' ? {asrPython:'/managed/qwen/python',asrModel:'/managed/qwen/model'} : {ttsPython:'/managed/tts-python',ttsModel:'/managed/tts',cosyRepo:'/managed/repo'};
          return;
        }
        if(name==='experimentalSpeechReference')return '/chosen/reference.wav';
        return previousInvoke(name,value);
      };
      $('settings').hidden=false; $('connectionPage').hidden=false;
      $('pilotModels').hidden=false; $('provider').value='deepseek';
      initPilotModels(); $('pilotExtras').open=true; await frame(); void 0;
    `);
    assert.deepEqual(
      await run(
        `[...$('voiceHost').options].filter(o=>!o.hidden).map(o=>o.value)`,
      ),
      ["off", "apple"],
    );
    assert.equal(await run(`$('voiceHost').value`), "apple");
    assert.equal(await run(`$('systemVoiceRow').hidden`), false);
    assert.equal(
      await run(
        `['ttsEngine','localSpeechFields','localAsrEngine','localTtsVoice'].some(id=>$(id))`,
      ),
      false,
    );
    await run(
      `$('speechVoice').value='Samantha'; await $('previewSystemVoice').onclick(); await frame(); void 0;`,
    );
    assert.equal(
      await run(`speechRequests.find(r=>r[0]==='previewVoice')[1].voice`),
      "Samantha",
    );
    assert.equal(
      await run(`speechRequests.some(r=>r[0].startsWith('localSpeech'))`),
      false,
    );
    assert.equal(await run(`$('experimentalSpeechFields').hidden`), false);
    assert.equal(await run(`$('experimentalAsr').value`), "apple");
    assert.equal(await run(`$('experimentalTts').value`), "system");
    assert.equal(
      await run(`speechRequests.some(r=>r[0]==='experimentalSpeechProbe')`),
      false,
      "opening Settings never starts/downloads a local model",
    );
    assert.equal(
      await run(
        `speechRequests.some(r=>r[0]==='experimentalSpeechInstall' && r[1]?.action==='install')`,
      ),
      false,
      "opening Settings only reads installation status",
    );
    await run(
      `$('experimentalAsr').value='funasr'; $('experimentalAsrPython').value='/local/python'; $('experimentalAsrModel').value='/local/streaming'; $('experimentalAsr').onchange(); void 0;`,
    );
    assert.match(await run(`$('voiceURL').textContent`), /FunASR/);
    assert.equal(
      await run(`experimentalSettings().asrModel`),
      "/local/streaming",
    );
    await run(`await $('experimentalAsrInstall').onclick(); void 0;`);
    assert.equal(await run(`experimentalSettings().asrModel`), "/managed/asr");
    assert.equal(await run(`experimentalSettings().asr`), "funasr");
    await run(`await $('experimentalQwenAsrInstall').onclick(); void 0;`);
    assert.equal(await run(`experimentalSettings().asr`), "qwen3-asr");
    assert.equal(
      await run(`experimentalSettings().asrModel`),
      "/managed/qwen/model",
    );
    assert.equal(
      await run(`experimentalSettings().asrPython`),
      "/managed/qwen/python",
    );
    assert.equal(
      await run(`experimentalSettings().ttsModel`),
      "",
      "Qwen installation never changes TTS paths",
    );
    assert.match(await run(`$('voiceURL').textContent`), /Qwen3-ASR.*窗口增量/);
    assert.equal(
      await run(
        `speechRequests.filter(r=>r[0]==='experimentalSpeechInstall' && r[1]?.action==='install').at(-1)[1].mode`,
      ),
      "qwen3-asr",
    );

    await run(`await $('experimentalTtsInstall').onclick(); void 0;`);
    assert.equal(await run(`experimentalSettings().ttsModel`), "/managed/tts");
    assert.equal(await run(`experimentalSettings().tts`), "system");
    assert.equal(await run(`experimentalSettings().voiceConsent`), false);
    assert.equal(
      await run(`speechRequests.some(r=>['voice','save'].includes(r[0]))`),
      false,
    );
    await run(
      `$('experimentalVoiceConsent').checked=true; $('experimentalPromptText').value='old recording'; await $('experimentalReferenceChoose').onclick(); void 0;`,
    );
    assert.equal(
      await run(`experimentalSettings().promptWav`),
      "/chosen/reference.wav",
    );
    assert.equal(await run(`experimentalSettings().promptText`), "");
    assert.equal(await run(`experimentalSettings().voiceConsent`), false);
    await run(
      `await handlers.ui('speechInstallProgress',{
        state:'running', revision:10, mode:'tts', phase:'model', phaseIndex:6, phaseCount:7,
        message:'从 ModelScope 下载模型', startedAt:Date.now()-65000, updatedAt:Date.now(),
        bytes:8*1024**2, total:16*1024**2, file:'模型.pt', filesDone:2, activeFiles:1,
        detail:'正在下载当前模型文件'
      }); renderSpeechInstall({state:'idle',revision:0}); void 0;`,
    );
    assert.equal(await run(`$('experimentalInstallCancel').disabled`), false);
    assert.match(
      await run(`$('experimentalInstallResult').textContent`),
      /CosyVoice.*第 6\/7 步.*下载模型/,
    );
    assert.equal(await run(`$('experimentalInstallBar').value`), 0.5);
    assert.match(
      await run(`$('experimentalInstallTransfer').textContent`),
      /当前文件 50%.*8.0 MiB.*16.0 MiB.*2 个文件/,
    );
    assert.equal(
      await run(`$('experimentalInstallFile').textContent`),
      "当前文件：模型.pt",
    );
    assert.match(
      await run(`$('experimentalInstallClock').textContent`),
      /1 分 5 秒/,
    );
    assert.equal(await run(`$('experimentalInstallProgress').hidden`), false);
    await run(
      `$('experimentalSpeechFields').open=true; $('experimentalInstallResult').scrollIntoView({block:'center'}); await frame(); void 0;`,
    );
    if (process.env.ANYDIVE_INK_PREVIEW_DIR) {
      fs.mkdirSync(process.env.ANYDIVE_INK_PREVIEW_DIR, { recursive: true });
      const screenshot = await send(
        "Page.captureScreenshot",
        { format: "png" },
        sessionId,
      );
      fs.writeFileSync(
        path.join(
          process.env.ANYDIVE_INK_PREVIEW_DIR,
          "speech-install-progress.png",
        ),
        Buffer.from(screenshot.data, "base64"),
      );
    }
    await run(`$('settings').hidden=true; $('settings').hidden=false; void 0;`);
    assert.equal(
      await run(`$('experimentalInstallBar').value`),
      0.5,
      "closing Settings must not reset progress",
    );
    await run(
      `await handlers.ui('speechInstallProgress',{state:'running',revision:11,mode:'tts',phase:'verify',phaseIndex:7,phaseCount:7,message:'本地加载检查',startedAt:Date.now()-65000,updatedAt:Date.now()-35000}); renderSpeechInstall({state:'running',revision:10,message:'stale model download',total:100,bytes:50}); void 0;`,
    );
    assert.equal(
      await run(`$('experimentalInstallBar').hasAttribute('value')`),
      false,
    );
    assert.match(
      await run(`$('experimentalInstallTransfer').textContent`),
      /暂无可用的百分比/,
    );
    assert.match(
      await run(`$('experimentalInstallClock').textContent`),
      /暂无新输出/,
    );
    assert.equal(await run(`$('experimentalInstallFile').textContent`), "");
    await run(
      `await handlers.ui('speechInstallProgress',{state:'failed',revision:12,message:'codeload.github.com 返回 HTTP 403'}); void 0;`,
    );
    assert.equal(await run(`$('experimentalInstallCancel').disabled`), true);
    assert.equal(await run(`$('experimentalInstallBar').hidden`), true);
    assert.equal(await run(`speechInstallTimer`), null);
    assert.match(
      await run(`$('experimentalInstallResult').textContent`),
      /HTTP 403/,
    );
    await run(
      `await handlers.ui('speechInstallProgress',{state:'running',revision:13,message:'retry dependencies',phase:'dependencies'}); void 0;`,
    );
    assert.equal(
      await run(`$('experimentalInstallBar').hasAttribute('value')`),
      false,
    );
    await run(
      `await handlers.ui('speechInstallProgress',{state:'cancelled',revision:14,message:'已取消'}); void 0;`,
    );
    assert.equal(await run(`$('experimentalInstallCancel').disabled`), true);
    assert.equal(await run(`speechInstallTimer`), null);
    await run(
      `await handlers.ui('speechInstallProgress',{state:'ready',revision:15,message:'已安装并完成加载检查'}); void 0;`,
    );
    assert.equal(await run(`$('experimentalInstallBar').value`), 1);
    assert.equal(await run(`$('experimentalInstallBar').hidden`), false);
    await run(
      `anydive.invoke=previousInvoke; $('settings').hidden=true; $('pilotModels').hidden=true; $('provider').value='api'; void 0;`,
    );
    assert.deepEqual(await run("errors"), []);
    console.log(
      "native defaults, retired preferences, opt-in local engines and system preview: passed",
    );
  }
  if (process.env.ANYDIVE_SPEECH_ONLY === "1") {
    await verifyNativeSpeech();
    return;
  }
  if (process.env.ANYDIVE_ORB_ONLY === "1") {
    await run(
      `callOn=false; voice=true; setImmersive(true,false); refresh(); void 0;`,
    );
    // Real Web Audio, but no microphone, speakers or permissions: a synthetic
    // oscillator feeds the same optional analyzer tap used by the renderer.
    await viewport(208, 124);
    await run(`
    voice=true; busy=false; refresh();
    const toneContext=new AudioContext({sampleRate:24000});
    const tone=toneContext.createOscillator(); tone.frequency.value=550;
    const gain=toneContext.createGain(); gain.gain.value=0;
    tone.connect(gain); orbVoiceMeter.attach(toneContext,gain); tone.start();
    await toneContext.resume();
    const keyLengths=()=>[...$('orbVoiceMeter').children].map(k=>Number(k.getAttribute('y1'))-Number(k.getAttribute('y2')));
    const logoBox=()=>{const b=$('immersiveOrb').querySelector('img').getBoundingClientRect();return [b.x,b.y,b.width,b.height];};
    const quietBox=logoBox();
    await new Promise(r=>setTimeout(r,150)); void 0;
  `);
    assert.equal(await run(`$('orbVoiceMeter').children.length`), 32);
    assert.equal(
      await run(`getComputedStyle($('orbVoiceMeter')).pointerEvents`),
      "none",
    );
    assert(await run(`keyLengths().every(n=>Math.abs(n-1.4)<0.01)`));
    await run(
      `gain.gain.value=0.1; await new Promise(r=>setTimeout(r,350)); void 0;`,
    );
    assert(
      await run(`Math.max(...keyLengths())>3`),
      "actual input energy extends the keys",
    );
    assert(
      await run(`keyLengths().some(n=>n<2)`),
      "frequency bands do not all pulse identically",
    );
    assert.equal(
      await run(`$('immersiveOrb').dataset.working`),
      "false",
      "sound is not model work",
    );
    assert(
      await run(`JSON.stringify(logoBox())===JSON.stringify(quietBox)`),
      "only keys move, never the logo or hit target",
    );
    for (const scheme of ["light", "dark"]) {
      await cdp("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: scheme }],
      });
      if (process.env.ANYDIVE_INK_PREVIEW_DIR) {
        fs.mkdirSync(process.env.ANYDIVE_INK_PREVIEW_DIR, { recursive: true });
        const shot = await cdp("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(
          path.join(
            process.env.ANYDIVE_INK_PREVIEW_DIR,
            `orb-voice-${scheme}.png`,
          ),
          Buffer.from(shot.data, "base64"),
        );
      }
    }
    await run(`await handlers.ui('busy',true); await frame(); void 0;`);
    assert.equal(
      await run(`getComputedStyle($('immersiveOrb'),'::after').animationName`),
      "orbWorking",
    );
    assert(
      await run(`Math.max(...keyLengths())>3`),
      "microphone and model-work indicators can coexist",
    );
    await cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    await run(`await frame(); void 0;`);
    assert(await run(`keyLengths().every(n=>Math.abs(n-1.4)<0.01)`));
    await cdp("Emulation.setEmulatedMedia", { features: [] });
    await run(
      `gain.gain.value=0; await new Promise(r=>setTimeout(r,1100)); void 0;`,
    );
    assert(
      await run(`keyLengths().every(n=>Math.abs(n-1.4)<0.01)`),
      "silence retracts, not an endless dance",
    );
    await run(`voice=false; refresh(); await frame(); void 0;`);
    assert.equal(
      await run(`getComputedStyle($('orbVoiceMeter')).display`),
      "none",
    );
    assert.equal(
      await run(`getComputedStyle($('immersiveOrb'),'::after').animationName`),
      "orbWorking",
    );
    await run(
      `orbVoiceMeter.disconnect(); tone.stop(); await toneContext.close(); busy=false; voice=true; refresh(); void 0;`,
    );
    await viewport(orbGeometry.width, orbGeometry.height);
    console.log(
      "orb piano keys follow real audio, retract at silence, keep the logo stable and preserve the independent work spinner: passed",
    );

    assert.deepEqual(await run("errors"), []);
    return;
  }
  await run(
    `requests.length=0; handlers.ui('cameraPip',{open:true,epoch:7,passThrough:false}); await new Promise(r=>setTimeout(r,350)); void 0;`,
  );
  assert.equal(
    await run(
      `$('callStage').hidden && !$('callPipThrough').hidden && cameraStream===camera && voice && callOn`,
    ),
    true,
  );
  assert.equal(
    await run(
      `requests.filter(v=>v[0]==='cameraPipFrame').every(v=>v[1].epoch===7 && v[1].image.startsWith('data:image/jpeg'))`,
    ),
    true,
  );
  assert(
    (await run(`requests.filter(v=>v[0]==='cameraPipFrame').length`)) >= 2,
  );
  assert(
    (await run(
      `requests.filter(v=>v[0]==='invoke' && v[1]==='cameraFrame').length`,
    )) <= 2,
  );
  await run(
    `$('callPipThrough').click(); $('callPip').click(); await frame(); void 0;`,
  );
  assert.equal(
    await run(
      `requests.some(v=>v[1]==='cameraPip' && v[2].action==='through') && requests.some(v=>v[1]==='cameraPip' && v[2].action==='close')`,
    ),
    true,
  );
  await run(
    `handlers.ui('cameraPip',{open:false,epoch:8,passThrough:false}); void 0;`,
  );
  assert.equal(
    await run(
      `!$('callStage').hidden && $('callPipThrough').hidden && cameraStream===camera && voice && callOn`,
    ),
    true,
  );
  console.log(
    "detached camera uses the existing stream, preserves call/voice, bounds model sampling and rejoins explicitly: passed",
  );
  await run(
    `handlers.ui('effectRecovery',[{id:4,from:'Mail',to:'Safari',state:'available'},{id:5,from:'Mail',to:'Safari',state:'unknown'}]); void 0;`,
  );
  assert.equal(
    await run(`$('effectRecoveryList').children[0].disabled`),
    false,
  );
  assert.equal(await run(`$('effectRecoveryList').children[1].disabled`), true);
  await run(`handlers.ui('effectRecovery',[]); void 0;`);
  await run(`$('quit').click(); void 0;`);
  assert.deepEqual(await run(`requests.filter(r => r[0] === 'quit')`), [
    ["quit"],
  ]);
  assert.equal(await run(`$('quit').textContent.trim()`), "退出");
  await run(`callOn=false; showCall(); await frame(); void 0;`);
  assert.equal(
    await run(`getComputedStyle($('panelCollapse')).display`),
    "flex",
  );
  assert.match(await run(`$('panelCollapse').title`), /收起.*悬浮图标/);
  assert.equal(
    await run(`$('panelCollapse').querySelector('span').textContent`),
    "收起",
  );
  await run(
    `$('panelCollapse').focus(); await new Promise(r=>setTimeout(r,30)); void 0;`,
  );
  assert.equal(
    await run(
      `!$('anydiveTooltip').hidden && $('anydiveTooltip').textContent.includes('收起')`,
    ),
    true,
  );
  async function pointerClick(id, count = 1) {
    const point = await run(`(() => {
      const r=$('${id}').getBoundingClientRect();
      return {x:r.x+r.width/2, y:r.y+r.height/2,
        hit:!!document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('#${id}')};
    })()`);
    assert.equal(point.hit, true, id + " must be visible and hit-testable");
    const { x, y } = point;
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    for (let clickCount = 1; clickCount <= count; clickCount++) {
      await cdp("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: "left",
        clickCount,
      });
      await cdp("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: "left",
        clickCount,
      });
    }
    await run("frame()");
  }
  // Verify real computed styles in both themes: manual collapse is a toolbar
  // action, not a permanently selected pill. Preserve keyboard accessibility.
  await viewport(478, 180);
  for (const scheme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: scheme }],
    });
    await cdp("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 4,
      y: 150,
    });
    await run(`document.activeElement?.blur(); await frame(); void 0;`);
    const appearance = () =>
      run(`(() => {
        const s = getComputedStyle($('panelCollapse'));
        return { background: s.backgroundColor, border: s.borderTopWidth,
          shadow: s.boxShadow, color: s.color, outline: s.outlineStyle,
          outlineWidth: s.outlineWidth,
          keyboardFocus: $('panelCollapse').matches(':focus-visible') };
      })()`);
    const idle = await appearance();
    assert.equal(idle.background, "rgba(0, 0, 0, 0)", scheme + " idle");
    assert.equal(idle.border, "0px");
    assert.equal(idle.shadow, "none");
    assert.equal(idle.outline, "none");
    assert.equal(
      idle.color,
      await run(`getComputedStyle($('quit')).color`),
      scheme + " matches adjacent toolbar text",
    );
    if (process.env.ANYDIVE_INK_PREVIEW_DIR) {
      fs.mkdirSync(process.env.ANYDIVE_INK_PREVIEW_DIR, { recursive: true });
      const shot = await cdp("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(
        path.join(
          process.env.ANYDIVE_INK_PREVIEW_DIR,
          `collapse-${scheme}.png`,
        ),
        Buffer.from(shot.data, "base64"),
      );
    }
    const point = await run(`(() => {
      const r=$('panelCollapse').getBoundingClientRect();
      return {x:r.x+r.width/2, y:r.y+r.height/2};
    })()`);
    await cdp("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...point,
    });
    await run(`frame()`);
    const hover = await appearance();
    assert.notEqual(hover.background, idle.background, scheme + " hover");
    assert.equal(hover.border, "0px");
    assert.equal(hover.outline, "none");
    // Establish real keyboard input modality before focusing the control.
    await cdp("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
    });
    await cdp("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
    });
    await run(`$('panelCollapse').focus(); await frame(); void 0;`);
    const focused = await appearance();
    assert.equal(focused.keyboardFocus, true);
    assert.equal(focused.outline, "solid");
    assert.equal(focused.outlineWidth, "2px");
    assert.equal(focused.border, "0px");
  }
  await cdp("Emulation.setEmulatedMedia", { features: [] });
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 150 });
  await run(`document.activeElement?.blur(); await frame(); void 0;`);
  console.log(
    "collapse appearance: transparent idle, borderless hover and keyboard-only focus in light/dark themes: passed",
  );
  for (const [width, listening, pinned] of [
    [360, false, false],
    [478, true, true],
    [1100, true, false],
  ]) {
    await viewport(width, 180);
    await run(
      `voice=${listening}; panelPinned=${pinned}; refresh(); showPanelPin(); await frame(); void 0;`,
    );
    assert.equal(
      await run(
        `$('panelCollapse').parentElement === $('command') && $('panelCollapse').getBoundingClientRect().right <= innerWidth && $('panelCollapse').getBoundingClientRect().left > $('go').getBoundingClientRect().left`,
      ),
      true,
    );
    assert.equal(await run(`$('panelCollapse').onpointerdown`), null);
    if (width === 360 && process.env.ANYDIVE_INK_PREVIEW_DIR) {
      fs.mkdirSync(process.env.ANYDIVE_INK_PREVIEW_DIR, { recursive: true });
      const shot = await cdp("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(
        path.join(process.env.ANYDIVE_INK_PREVIEW_DIR, "manual-collapse.png"),
        Buffer.from(shot.data, "base64"),
      );
    }
    await run(`globalThis.collapseRequestStart=requests.length; void 0;`);
    await pointerClick("panelCollapse");
    assert.equal(
      await run(
        `immersive && !$('immersiveOrb').hidden && voice===${listening} && cameraStream===camera`,
      ),
      true,
    );
    assert.deepEqual(
      await run(
        `requests.slice(collapseRequestStart).filter(r=>r[0]==='immersive')`,
      ),
      [["immersive", true]],
    );
    assert.equal(
      await run(
        `requests.slice(collapseRequestStart).some(r=>r[0]==='barDrag'||r[0]==='command'||r[0]==='invoke')`,
      ),
      false,
    );
    await pointerClick("immersiveOrb", 2);
    assert.equal(await run(`immersive`), false);
  }
  await viewport(478, 670);
  await run(
    `voice=true; panelPinned=false; showPanelPin(); await frame(); void 0;`,
  );
  for (const [key, code, windowsVirtualKeyCode] of [
    ["Enter", "Enter", 13],
    [" ", "Space", 32],
  ]) {
    await run(`$('panelCollapse').focus(); void 0;`);
    await cdp("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      text: key === "Enter" ? "\r" : " ",
      windowsVirtualKeyCode,
    });
    await cdp("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode,
    });
    assert.equal(
      await run(`immersive`),
      true,
      key + " activates the minimize button",
    );
    await pointerClick("immersiveOrb", 2);
    assert.equal(await run(`immersive`), false);
  }
  await run(`callOn=true; showCall(); await frame(); void 0;`);
  assert.equal(
    await run(`getComputedStyle($('panelCollapse')).display`),
    "none",
  );
  assert.equal(
    await run(
      `$('callCollapse').querySelector('img').getAttribute('aria-hidden')`,
    ),
    "true",
  );
  console.log(
    "visible right-edge collapse, real pointer/keyboard clicks, pinned/voice/narrow layouts and orb expansion: passed",
  );
  const assistPoint = await run(
    `(() => { const r=$('callAssist').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`,
  );
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...assistPoint });
  await run(`await new Promise(r=>setTimeout(r,240)); void 0;`);
  assert.equal(
    await run(`$('callAssist').querySelector('small').textContent`),
    "已开启",
  );
  assert.equal(
    await run(
      `!$('anydiveTooltip').hidden && $('anydiveTooltip').textContent.includes('已开启')`,
    ),
    true,
  );
  assert.equal(
    await run(`getComputedStyle($('anydiveTooltip')).pointerEvents`),
    "none",
  );
  await run(`callAssist=false; showCall(); await frame(); void 0;`);
  assert.equal(
    await run(`$('callAssist').querySelector('small').textContent`),
    "已关闭",
  );
  assert.equal(
    await run(`$('anydiveTooltip').textContent.includes('已关闭')`),
    true,
  );
  await run(
    `$('gear').focus(); await new Promise(r=>setTimeout(r,30)); void 0;`,
  );
  assert.equal(
    await run(
      `!$('anydiveTooltip').hidden && $('anydiveTooltip').textContent === '设置'`,
    ),
    true,
  );
  await run(
    `document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); callAssist=true; showCall(); void 0;`,
  );
  assert.equal(await run(`$('anydiveTooltip').hidden`), true);
  console.log(
    "screen sharing has visible on/off state and live, keyboard-accessible renderer tooltips: passed",
  );
  // The camera marker is now a live tracker, not a mirrored snapshot. Give
  // both reference and real captureStream frames deterministic texture.
  await run(`
    const texture=canvas.getContext('2d'); let seed=17;
    for(let y=0;y<180;y+=4) for(let x=0;x<320;x+=4) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const c=40+(seed%180); texture.fillStyle='rgb('+c+','+c+','+c+')';
      texture.fillRect(x,y,4,4);
    }
    camera.getVideoTracks()[0].requestFrame?.();
    await new Promise(r=>setTimeout(r,1100));
    cameraMirrored=true; showCall(); void 0;
  `);
  async function waitMarker(selector) {
    return run(`await (async () => {
      for(let i=0;i<40;i++) {
        if($('callLocationImage').querySelector('${selector}')) return true;
        await new Promise(r=>setTimeout(r,25));
      }
      return false;
    })()`);
  }
  await run(
    `handlers.ui('locationHint', {revision:1, markerId:1, image:canvas.toDataURL('image/png'), width:320, height:180, box:[100,200,300,400], ttl:5000}); void 0;`,
  );
  assert.equal(
    await waitMarker("ellipse"),
    true,
    "live camera renders tracked circle",
  );
  assert.deepEqual(
    await run(
      `['cx','cy','rx','ry'].map(k=>Math.round(Number($('callLocationImage').querySelector('ellipse').getAttribute(k))))`,
    ),
    [80, 72, 60, 48],
  );
  assert.equal(
    await run(`getComputedStyle($('callLocation')).pointerEvents`),
    "none",
  );
  assert.equal(
    await run(`getComputedStyle($('callLocationImage')).transform`),
    "matrix(-1, 0, 0, 1, 0, 0)",
  );
  assert.equal(
    await run(`$('callLocationLabel').textContent.includes('标记')`),
    true,
  );
  assert.equal(
    await run(
      `requests.some(r=>r[0]==='locationHintReceipt'&&r[1]?.state==='rendered'&&r[1]?.markerId===1)`,
    ),
    true,
  );
  const geometry = await run(`(() => {
    const svg=$('callLocationImage'), mark=svg.querySelector('ellipse');
    const center=() => {
      const p=svg.createSVGPoint(); p.x=Number(mark.getAttribute('cx')); p.y=Number(mark.getAttribute('cy'));
      const shown=p.matrixTransform(svg.getScreenCTM()), bounds=svg.getBoundingClientRect();
      return {x:shown.x,y:shown.y,center:(bounds.left+bounds.right)/2};
    };
    const attributes=[mark.getAttribute('cx'),mark.getAttribute('cy')];
    cameraMirrored=false; showCall(); const normal=center();
    cameraMirrored=true; showCall(); const mirrored=center();
    return {normal,mirrored,attributes,after:[mark.getAttribute('cx'),mark.getAttribute('cy')]};
  })()`);
  assert.deepEqual(
    geometry.after,
    geometry.attributes,
    "stored marker coordinates never flip",
  );
  assert(
    Math.abs(
      geometry.normal.x -
        geometry.normal.center +
        (geometry.mirrored.x - geometry.mirrored.center),
    ) < 1,
    "displayed camera marker flips exactly once",
  );
  assert(
    Math.abs(geometry.normal.y - geometry.mirrored.y) < 1,
    "camera marker vertical direction is unchanged",
  );
  await run(
    `handlers.ui('locationHint', {revision:2, markerId:2, image:canvas.toDataURL('image/png'), width:320, height:180, box:[100,200,300,400], shape:'box'}); void 0;`,
  );
  assert.equal(await waitMarker("rect"), true);
  assert.deepEqual(
    await run(
      `['x','y','width','height'].map(k=>Math.round(Number($('callLocationImage').querySelector('rect').getAttribute(k))))`,
    ),
    [20, 24, 120, 96],
  );
  await run(
    `handlers.ui('locationHint', {revision:1, markerId:1, image:canvas.toDataURL('image/png'), width:320, height:180, box:[100,200,300,400]}); void 0;`,
  );
  assert.equal(
    await run(`!!$('callLocationImage').querySelector('rect')`),
    true,
  );
  await run(
    `handlers.ui('locationHint', {revision:3, markerId:3, image:canvas.toDataURL('image/png'), width:320, height:180, box:[100,200,300,400], ttl:5000}); await new Promise(r=>setTimeout(r,2700)); void 0;`,
  );
  assert.equal(
    await run(`$('callLocationImage').hasAttribute('hidden')`),
    true,
  );
  assert.equal(await run(`$('callLocationImage').childElementCount`), 0);
  assert.equal(
    await run(
      `voice && cameraStream===camera && camera.getVideoTracks()[0].readyState==='live'`,
    ),
    true,
  );
  await run(
    `handlers.ui('locationHint', null); cameraMirrored=false; showCall(); void 0;`,
  );
  console.log(
    "live camera tracking, mirror alignment, render receipts, stale marker fencing and bounded expiry: passed",
  );
  await run(
    `await openSettings(prefs); tabs('Connection'); $('keychainDetails').open=true; await frame(); void 0;`,
  );
  assert.equal(await run(`$('keychainIntro').hidden`), true);
  assert.match(
    await run(`$('keychainPurpose').textContent`),
    /AnyDive Local Storage/,
  );
  await run(
    `prefs.onboarded=false; pilotAccountsUI.localKeys(); panel.scrollTop=0; await frame(); void 0;`,
  );
  assert.equal(await run(`$('keychainIntro').hidden`), false);
  assert.equal(
    await run(
      `$('keychainIntro').getBoundingClientRect().bottom < innerHeight`,
    ),
    true,
  );
  assert.equal(
    await run(
      `cameraStream===camera && camera.getVideoTracks()[0].readyState==='live'`,
    ),
    true,
  );
  await run(
    `$('save').scrollIntoView({block:'center'}); await frame(); void 0;`,
  );
  assert.equal(
    await run(
      `(() => { const r=$('save').getBoundingClientRect(); return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('#save') !== null; })()`,
    ),
    true,
  );
  assert.equal(await run(`$('settings').scrollTop`), 0);
  await run(
    `prefs.onboarded=true; pilotAccountsUI.localKeys(); $('keychainDetails').open=false; tabs('Permissions'); await frame(); void 0;`,
  );
  console.log(
    "Keychain explanation is visible during onboarding; expanded details keep the save button reachable during a call: passed",
  );
  const pinned =
    await run(`panel.scrollTop = panel.scrollHeight; await frame(); (() => {
    const rect = $('windowHandle').getBoundingClientRect();
    return { top: rect.top, hit: document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('#windowHandle') != null,
      region: getComputedStyle($('ownerNickname')).webkitAppRegion, owner: $('ownerNickname').value, guest: $('guestProfiles').querySelector('input').value };
  })()`);
  assert(
    pinned.hit && pinned.top >= 0 && pinned.top < 50,
    JSON.stringify(pinned),
  );
  assert.equal(pinned.region, "no-drag");
  assert.equal(pinned.owner, "测试主人");
  assert.equal(await run(`$('inkDuration').value`), "30");
  assert.match(pinned.guest, /测试来宾/);
  await run(`globalThis.settingsDragStart=requests.length; void 0;`);
  await cdp("Input.dispatchMouseEvent", {
    type: "mousePressed",
    button: "left",
    clickCount: 1,
    x: 240,
    y: pinned.top + 10,
  });
  await cdp("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    button: "left",
    buttons: 1,
    x: 280,
    y: pinned.top + 25,
  });
  await cdp("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    button: "left",
    clickCount: 1,
    x: 280,
    y: pinned.top + 25,
  });
  assert.deepEqual(
    await run(
      `requests.slice(settingsDragStart).filter(r => r[0] === 'barDrag').map(r => r[1])`,
    ),
    ["start", "move", "end"],
  );
  console.log(
    "scrolled settings retain a real draggable grip and editable profiles: passed",
  );
  assert.deepEqual(
    await run(`({
      owner: ['ownerNickname', 'ownerNicknameSave', 'voiceprintEnroll', 'voiceprintReset', 'voiceprintStatus'].every(id => $(id).closest('#ownerProfile')),
      guest: ['guestNickname', 'guestEnroll', 'guestConsent', 'guestProfiles'].every(id => $(id).closest('#guestProfileGroup')),
      compact: !$('guestAdd').open && !$('guestProfiles').firstElementChild.open,
      summary: $('guestProfiles').querySelector('summary').textContent,
    })`),
    { owner: true, guest: true, compact: true, summary: "测试来宾声纹已录入" },
  );
  await run(`
    $('ownerNickname').value = '新主人'; $('ownerNicknameSave').click(); await frame();
    $('guestProfiles').firstElementChild.open = true;
    $('guestProfiles').querySelector('input').value = '新来宾';
    $('guestProfiles').querySelector('button').click(); await frame(); void 0;
  `);
  assert.equal(await run(`profiles.ownerName`), "新主人");
  assert.equal(await run(`profiles.guests[0].name`), "新来宾");
  assert.equal(await run(`$('guestProfiles').firstElementChild.open`), true);
  assert.equal(
    await run(`$('voiceprintReset').textContent.trim()`),
    "删除声纹",
  );
  // Consent on the add form must not authorize another person's re-recording.
  await run(`
    $('guestConsent').checked = true;
    $('guestProfiles').querySelector('[data-guest-record]').click(); await frame(); void 0;
  `);
  assert.equal(
    await run(
      `requests.some(r => r[0] === 'invoke' && r[1] === 'voiceprintRecording')`,
    ),
    false,
  );
  assert.equal(await run(`$('guestEnroll').disabled`), false);
  await run(`
    voiceprintTarget = {role:'guest', id:'profile-test'};
    voiceprintCapture = {remaining:3000}; renderVoiceprint(); void 0;
  `);
  assert.equal(await run(`$('voiceprintStatus').textContent`), "声纹已录入");
  assert.match(
    await run(
      `$('guestProfiles').querySelector('[data-guest-status]').textContent`,
    ),
    /3 秒/,
  );
  await run(
    `voiceprintCapture = null; voiceprintTarget = null; renderVoiceprint(); $('guestAdd').open = true; void 0;`,
  );
  await viewport(350, 450);
  for (const id of [
    "ownerNickname",
    "voiceprintEnroll",
    "guestNickname",
    "guestEnroll",
  ]) {
    const visible = await run(`
      $('${id}').scrollIntoView({block:'center'}); await frame(); (() => {
        const r = $('${id}').getBoundingClientRect();
        return r.x >= 0 && r.right <= innerWidth && document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)?.closest('#${id}') != null;
      })()
    `);
    assert(visible, id + " must remain reachable in compact video settings");
  }
  assert.equal(await run(`panel.scrollWidth <= panel.clientWidth`), true);
  assert.equal(await run(`camera.getVideoTracks()[0].readyState`), "live");
  await viewport(478, 670);
  if (process.env.ANYDIVE_INK_PREVIEW_DIR) {
    await run(`
      warning(); $('guestAdd').open = false;
      $('guestProfiles').firstElementChild.open = false;
      $('ownerProfile').scrollIntoView({block:'start'}); await frame(); void 0;
    `);
    fs.mkdirSync(process.env.ANYDIVE_INK_PREVIEW_DIR, { recursive: true });
    const shot = await cdp("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(
      path.join(process.env.ANYDIVE_INK_PREVIEW_DIR, "profiles.png"),
      Buffer.from(shot.data, "base64"),
    );
  }
  console.log(
    "owner and guest nickname/voiceprint groups are compact, editable in calls, scrollable and consent-isolated: passed",
  );
  await run(`
    const originalInvoke = anydive.invoke;
    let finishBegin, microphoneRequests = 0;
    anydive.invoke = async (name, value) => {
      if (name === 'voiceprintRecording' && !value) return new Promise(resolve => { finishBegin = resolve; });
      if (name === 'voiceprintRecording') { requests.push(['recording-end', value.token]); return; }
      return originalInvoke(name, value);
    };
    Object.defineProperty(navigator, 'mediaDevices', {value: {getUserMedia: async () => { microphoneRequests++; throw Error('Unexpected microphone'); }}});
    const enrollment = enrollVoiceprint();
    await frame(); closeSettings(); finishBegin(41); await enrollment;
    void 0;
  `);
  assert.equal(await run("microphoneRequests"), 0);
  assert.equal(
    await run(`requests.some(r => r[0] === 'recording-end' && r[1] === 41)`),
    true,
  );
  console.log(
    "closing settings during enrollment setup never opens a late microphone: passed",
  );
  await run(
    `closeSettings(); input.value = '未发送的文字'; await handlers.ui('autoImmerse'); void 0;`,
  );
  assert.equal(await run("immersive"), false);
  await run(`input.value = ''; await handlers.ui('autoImmerse'); void 0;`);
  assert.equal(
    await run("immersive"),
    false,
    "a call never auto-collapses on blur",
  );
  await run(
    `await $('pinPanel').onclick(); await handlers.ui('autoImmerse'); void 0;`,
  );
  assert.equal(await run("panelPinned"), true);
  assert.equal(await run(`$('pinPanel').getAttribute('aria-pressed')`), "true");
  assert.equal(await run("immersive"), false);
  await run(
    `await $('pinPanel').onclick(); $('callCollapse').onclick(); void 0;`,
  );
  assert.equal(await run("immersive"), true);
  await viewport(orbGeometry.width, orbGeometry.height);
  const orb = await run(`await frame(); (() => {
    const r = $('immersiveOrb').getBoundingClientRect();
    return { x:r.x, y:r.y, width:r.width, height:r.height, cameraLive: camera.getVideoTracks()[0].readyState === 'live',
      visible: [...panel.children].filter(e => e.getClientRects().length && getComputedStyle(e).display !== 'none').map(e => e.id) };
  })()`);
  assert.deepEqual(orb, {
    x: (orbGeometry.width - orbGeometry.diameter) / 2,
    y: orbGeometry.inset,
    width: orbGeometry.diameter,
    height: orbGeometry.diameter,
    cameraLive: true,
    visible: ["immersiveOrb"],
  });
  assert.equal(
    await run(`$('immersiveOrb').querySelector('img').naturalWidth > 0`),
    true,
  );
  assert.equal(
    await run(`getComputedStyle($('immersiveOrb')).animationName`),
    "none",
  );
  assert.equal(
    await run(`getComputedStyle($('immersiveOrb'), '::after').content`),
    "none",
  );
  // Real IPC lifecycle drives the rim, not microphone/camera sampling.
  await run(`await handlers.ui('busy',true); await frame(); void 0;`);
  assert.equal(
    await run(`$('immersiveOrb').getAttribute('aria-busy')`),
    "true",
  );
  assert.match(await run(`$('immersiveOrb').title`), /正在处理.*展开/);
  assert.equal(
    await run(`getComputedStyle($('immersiveOrb'), '::after').animationName`),
    "orbWorking",
  );
  assert.equal(
    await run(`getComputedStyle($('immersiveOrb'), '::after').pointerEvents`),
    "none",
  );
  await run(
    `await handlers.ui('question',{id:'fixture-question',question:'选择哪个？',options:[]}); void 0;`,
  );
  assert.equal(
    await run(`getComputedStyle($('immersiveOrb'), '::after').animationName`),
    "none",
  );
  assert.match(await run(`$('immersiveOrb').title`), /等待回答/);
  await run(`await handlers.ui('question',null); await frame(); void 0;`);
  assert.equal(
    await run(`getComputedStyle($('immersiveOrb'), '::after').animationName`),
    "orbWorking",
  );
  assert.equal(await run(`getComputedStyle(panel).overflow`), "visible");
  for (const scheme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: scheme }],
    });
    assert.equal(
      await run(`getComputedStyle($('immersiveOrb'), '::after').animationName`),
      "orbWorking",
    );
    if (process.env.ANYDIVE_INK_PREVIEW_DIR) {
      fs.mkdirSync(process.env.ANYDIVE_INK_PREVIEW_DIR, { recursive: true });
      const shot = await cdp("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(
        path.join(
          process.env.ANYDIVE_INK_PREVIEW_DIR,
          `orb-working-${scheme}.png`,
        ),
        Buffer.from(shot.data, "base64"),
      );
    }
  }
  await cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  assert.equal(
    await run(`getComputedStyle($('immersiveOrb'), '::after').animationName`),
    "none",
  );
  assert.equal(
    await run(`getComputedStyle($('immersiveOrb'), '::after').content`),
    '""',
  );
  await cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });
  await run(`setImmersive(false,false); void 0;`);
  assert.equal(
    await run(`getComputedStyle($('immersiveOrb'), '::after').animationName`),
    "none",
  );
  await run(`setImmersive(true,false); void 0;`);
  for (const state of [false, true, false]) {
    await run(`await handlers.ui('busy',${state}); await frame(); void 0;`);
    assert.equal(
      await run(`getComputedStyle($('immersiveOrb'), '::after').animationName`),
      state ? "orbWorking" : "none",
    );
  }
  await run(`await handlers.ui('narrating',true); void 0;`);
  assert.equal(await run(`$('immersiveOrb').dataset.working`), "false");
  await run(`await handlers.ui('narrating',false); void 0;`);
  await run(
    `await handlers.ui('busy',true); await handlers.ui('reset'); void 0;`,
  );
  assert.equal(await run(`$('immersiveOrb').dataset.working`), "false");
  assert.equal(await run(`voice || busy || waiting || narrating`), false);
  assert.equal(
    await run(
      `cameraStream===camera && camera.getVideoTracks()[0].readyState==='live'`,
    ),
    true,
  );
  await run(`voice=true; refresh(); void 0;`);
  console.log(
    "orb rim follows task work, stops for questions/completion, supports reduced motion and never moves the logo: passed",
  );
  await pointerClick("immersiveOrb", 2);
  await viewport(478, 670);
  assert.equal(await run("immersive"), false);
  await checkCall(
    "orb expands back to the same live call without duplicate controls",
  );
  await run(`$('command').requestSubmit(); void 0;`);
  assert.equal(
    await run(`requests.some(r => r[0] === 'invoke' && r[1] === 'voice')`),
    false,
  );
  await run(`await applyCall({active:false}); await frame(); void 0;`);
  assert.equal(
    await run(
      `['replyAudio','modeBadge','gear','quit'].every(id => $(id).parentElement === $('commandToolsScroll'))`,
    ),
    true,
  );
  assert.equal(
    await run(`document.documentElement.classList.contains('inCall')`),
    false,
  );
  // Regression: starting voice used to hide Settings, and the intrinsic
  // toolbar minimum prevented shrinking. Wide panels grow only the input;
  // narrow panels retain every control in a horizontally scrollable strip.
  await run(
    `prefs.visionProvider='fixture'; prefs.visionEnabled=true; voice=true; busy=false; refresh(); void 0;`,
  );
  const toolbarGeometry = () =>
    run(`(() => {
    const port=$('commandToolsScroll');
    return {
      input: $('entry').getBoundingClientRect().width,
      gear: $('gear').getBoundingClientRect().width,
      stop: $('stop').getBoundingClientRect().width,
      scrollable: port.scrollWidth > port.clientWidth,
      next: !$('commandToolsNext').hidden,
      buttons: [...port.children].filter(e=>!e.hidden).every(e=>getComputedStyle(e).display!=='none'),
      pageFits: document.documentElement.scrollWidth===innerWidth,
    };
  })()`);
  await viewport(1100, 180);
  await run("frame()");
  const wide = await toolbarGeometry();
  await viewport(1200, 180);
  await run("frame()");
  const wider = await toolbarGeometry();
  assert.equal(Math.round(wider.input - wide.input), 100);
  assert.equal(wider.gear, wide.gear);
  assert.equal(wider.stop, wide.stop);
  assert.equal(wider.scrollable, false);
  for (const width of [478, 360, 420, 360]) {
    await viewport(width, 180);
    await run("frame()");
    const narrow = await toolbarGeometry();
    assert.equal(narrow.input, 120);
    assert.equal(narrow.scrollable, true);
    assert.equal(narrow.next, true);
    assert.equal(narrow.buttons, true);
    assert.equal(narrow.pageFits, true);
  }
  await run(
    `$('commandToolsScroll').scrollLeft=0; await frame(); $('commandToolsNext').click(); await frame(); void 0;`,
  );
  assert(
    await run(`$('commandToolsScroll').scrollLeft > 0`),
    JSON.stringify(
      await run(
        `({left:$('commandToolsScroll').scrollLeft,width:$('commandToolsScroll').clientWidth,total:$('commandToolsScroll').scrollWidth,next:$('commandToolsNext').disabled,group:$('commandTools').clientWidth})`,
      ),
    ),
  );
  await run(`$('gear').focus(); await frame(); void 0;`);
  assert.equal(
    await run(
      `(() => {const b=$('gear').getBoundingClientRect(), p=$('commandToolsScroll').getBoundingClientRect(); return b.left>=p.left && b.right<=p.right;})()`,
    ),
    true,
  );
  await run(`$('vision').focus(); await frame(); void 0;`);
  const screenIcon = await run(
    `(() => {const r=$('vision').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`,
  );
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...screenIcon });
  await run(`new Promise(r=>setTimeout(r,230))`);
  assert.equal(
    await run(
      `!$('anydiveTooltip').hidden && $('anydiveTooltip').textContent.includes('已开启')`,
    ),
    true,
    JSON.stringify(
      await run(
        `({tip: $('anydiveTooltip').textContent, hidden: $('anydiveTooltip').hidden, label: $('vision').getAttribute('aria-label'), hit:document.elementFromPoint(${screenIcon.x},${screenIcon.y})?.id})`,
      ),
    ),
  );
  await viewport(360, 210);
  await run("frame()");
  assert.equal(
    await run(`!$('anydiveTooltip').hidden`),
    true,
    "resize must not silently remove a stationary hover tip",
  );
  await run(
    `$('barResizeWidth').focus(); $('barResizeWidth').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})); void 0;`,
  );
  assert.equal(
    await run(`requests.filter(r=>r[0]==='barWidth').at(-1)[1]`),
    400,
  );
  await viewport(478, 670);
  await run(
    `document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); voice=false; refresh(); await frame(); void 0;`,
  );
  console.log(
    "independent width, input expansion, scrolling controls, voice Settings and compact hover tips: passed",
  );
  assert.deepEqual(await run("errors"), []);
  await run(`$('quit').click(); void 0;`);
  assert.equal(await run(`requests.filter(r => r[0] === 'quit').length`), 2);
  console.log(
    "call exit restores compact controls; empty text submit does not toggle ASR: passed",
  );
  await verifyNativeSpeech();
  // Exercise the production air-control UI with a synthetic camera and a
  // fake controller. No native input, credentials or model requests occur.
  await run(`
    let airState = {sessionId: 90, epoch: 1, phase: 'setup', selected: true};
    const invokeBeforeAir = anydive.invoke;
    anydive.invoke = async (name, value) => {
      if (name !== 'gameMode') return invokeBeforeAir(name, value);
      requests.push(['invoke', name, value]);
      if (value.action === 'configure') airState = {...airState, epoch: airState.epoch + 1, phase: 'preview', rule: value.mapping, consent: value.mapping.consent, canActivate: true};
      if (value.action === 'preview') airState = {...airState, epoch: airState.epoch + 1, phase: 'preview', canActivate: true};
      if (value.action === 'activate') airState = {...airState, phase: 'active', playing: true};
      if (value.action === 'start') airState = {...airState, epoch: airState.epoch + 1, phase: 'paused', playing: true};
      if (value.action === 'edit') airState = {...airState, epoch: airState.epoch + 1, phase: 'paused', playing: false};
      if (value.action === 'revokeConsent') airState = {...airState, epoch: airState.epoch + 1, phase: 'paused', consent: false};
      if (value.action === 'allowConsent') airState = {...airState, consent: true};
      if (value.action === 'pause') airState = {...airState, epoch: airState.epoch + 1, phase: 'paused'};
      if (value.action === 'confirm') airState = {...airState, epoch: airState.epoch + 1, phase: 'paused', proposal: null, conversation: ''};
      if (value.action === 'close') airState = {...airState, phase: 'off'};
      if (value.action === 'open') airState = {...airState, sessionId: airState.sessionId + 1, phase: 'setup', playing: false};
      return airState;
    };
    const airCanvas = document.createElement('canvas'); airCanvas.width = 320; airCanvas.height = 240;
    airCanvas.getContext('2d').fillRect(0, 0, 320, 240);
    const airCamera = airCanvas.captureStream(30);
    let airCameraRequests = 0;
    navigator.mediaDevices.getUserMedia = async (options) => { airCameraRequests++; if (options.audio !== false) throw Error('Air control requested audio'); return airCamera; };
    await $('gameButton').onclick();
    $('gameAction').value = 'drag'; $('gameAction').onchange();
    await $('gamePreview').onclick(); await frame();
    void 0;
  `);
  assert.equal(
    await run(`$('gamePanel').hidden || $('gameBegin').disabled`),
    false,
  );
  assert.equal(await run("airCameraRequests"), 1);
  await run(
    `await handlers.ui('game-sample', {id: 12, epoch: airState.epoch, sessionId: airState.sessionId}); void 0;`,
  );
  assert.equal(
    await run(`requests.filter(r => r[0] === 'gameFrame').length`),
    1,
  );
  assert.equal(
    await run(
      `requests.some(r => r[0] === 'invoke' && r[1] === 'gameMode' && r[2].action === 'activate')`,
    ),
    false,
  );
  await run(
    `await $('gameBegin').onclick(); await frame(); setImmersive(false); await handlers.ui('game', airState); void 0;`,
  );
  assert.equal(
    await run("immersive"),
    false,
    "expanding an active session must not immediately collapse again",
  );
  assert.equal(
    await run(
      "$('gameAction').disabled && $('gameSelect').disabled && $('gameCalibrate').disabled",
    ),
    true,
  );
  await run(
    `await $('gamePause').onclick(); await $('gamePreview').onclick(); void 0;`,
  );
  assert.equal(await run("airState.playing"), true);
  assert.equal(
    await run(
      "requests.filter(r => r[0] === 'invoke' && r[1] === 'gameMode').at(-1)[2].action",
    ),
    "preview",
    "locked preview must not reconfigure rules",
  );
  await run(`await $('gameEdit').onclick(); void 0;`);
  assert.equal(await run("$('gameAction').disabled"), false);
  await run(
    `$('gameAction').value = 'click'; $('gameAction').onchange(); await frame(); void 0;`,
  );
  assert.equal(await run("$('gameBegin').disabled"), true);
  assert.equal(await run("$('gameConsentRow').hidden"), false);
  assert.equal(await run("airState.phase"), "paused");
  await run(`
    $('gameConsent').checked = true; $('gameConsent').onchange();
    await $('gamePreview').onclick(); await frame();
    await $('gameStart').onclick(); await frame();
    const staleAir = {...airState};
    $('gameConsent').checked = false; $('gameConsent').onchange(); await frame();
    void 0;
  `);
  assert.equal(
    await run("airState.phase"),
    "paused",
    "revoking consent in preview stops the old mapping",
  );
  assert.equal(await run("airState.playing"), true);
  assert.equal(await run("airState.consent"), false);
  assert.equal(
    await run("$('gamePreview').disabled && $('gameConsent').disabled"),
    true,
  );
  assert.equal(await run("$('gameEdit').hidden"), false);
  assert.equal(
    await run("GameUI.apply(staleAir)"),
    false,
    "old snapshots cannot restore preview after pause",
  );
  await run(`
    await $('gameEdit').onclick();
    airState = {...airState, conversation: '攻击用空格 <img src=x>', proposal: {id: 771, operation: '攻击 → key space'}};
    await handlers.ui('game', airState); await frame(); void 0;
  `);
  assert.equal(await run("$('gameConfirm').hidden"), false);
  assert.equal(await run("$('gameDiscussionText').children.length"), 0);
  assert.equal(
    await run("$('gameProposedOperation').textContent"),
    "攻击 → key space",
  );
  await run(`await $('gameConfirm').onclick(); void 0;`);
  assert.equal(
    await run(
      `requests.some(r => r[0] === 'invoke' && r[1] === 'gameMode' && r[2].action === 'confirm' && r[2].id === 771)`,
    ),
    true,
  );
  await run(`await $('gameClose').onclick(); await frame(); void 0;`);
  assert.equal(await run("airCamera.getVideoTracks()[0].readyState"), "ended");
  console.log(
    "air-control UI previews without input, requires consent, pauses edited mappings and preserves explicit expansion: passed",
  );
  await run(`
    await $('gameButton').onclick();
    let grantAir;
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => { grantAir = resolve; });
    const pendingAir = $('gamePreview').onclick();
    await frame(); await $('gameClose').onclick();
    const lateAir = airCanvas.captureStream(30); grantAir(lateAir); await pendingAir;
    void 0;
  `);
  assert.equal(await run("lateAir.getVideoTracks()[0].readyState"), "ended");
  assert.equal(await run("$('gameVideo').srcObject"), null);
  assert.deepEqual(await run("errors"), []);
  console.log(
    "closing air control before camera permission resolves never opens a late camera: passed",
  );
  // A second renderer checks the independent SVG surface, not just its parser.
  const inkTarget = await send("Target.createTarget", { url: "about:blank" });
  const inkSession = await send("Target.attachToTarget", {
    targetId: inkTarget.targetId,
    flatten: true,
  });
  const inkCDP = (method, params) => send(method, params, inkSession.sessionId);
  const inkRun = async (expression) => {
    const result = await inkCDP("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      replMode: true,
    });
    if (result.exceptionDetails)
      throw Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text,
      );
    return result.result.value;
  };
  await inkCDP("Page.enable");
  await inkCDP("Page.bringToFront");
  await inkCDP("Emulation.setDeviceMetricsOverride", {
    width: 640,
    height: 400,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const inkFrame = await inkCDP("Page.getFrameTree");
  const inkHTML = fs
    .readFileSync(path.join(root, "ink.html"), "utf8")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gu, "");
  await inkCDP("Page.setDocumentContent", {
    frameId: inkFrame.frameTree.frame.id,
    html: inkHTML,
  });
  await inkRun(
    `const sent = [], handlers = {}; const anydive = {on:(name,fn)=>{handlers[name]=fn;}, send:(...v)=>sent.push(v)}; void 0;`,
  );
  for (const file of ["screen-ink.js", "ink.js"])
    await inkRun(fs.readFileSync(path.join(root, file), "utf8"));
  const ink = require("../app/screen-ink");
  const inkBounds = { width: 640, height: 400 };
  const scene = {
    ...inkBounds,
    revision: 1,
    strokes: ["画圆", "画横线", "画箭头", "画方框"].map((text, i) =>
      ink.stroke(ink.command(text), i + 1, inkBounds),
    ),
  };
  await inkRun(
    `handlers.ink(${JSON.stringify(scene)}); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); void 0;`,
  );
  assert.deepEqual(await inkRun(`sent.at(-1)`), [
    "inkRendered",
    { revision: 1, count: 4, width: 640, height: 400 },
  ]);
  assert.deepEqual(
    await inkRun(
      `[...document.querySelector('#inkStrokes').children].map(e=>e.tagName)`,
    ),
    ["ellipse", "path", "path", "rect"],
  );
  await inkRun(
    `handlers.ink({width:640,height:400,revision:2,strokes:[]}); handlers.ink(${JSON.stringify(scene)}); await new Promise(resolve=>requestAnimationFrame(resolve)); void 0;`,
  );
  assert.equal(
    await inkRun(`document.querySelector('#inkStrokes').childElementCount`),
    0,
  );
  // Readiness is not completion; nothing starts until main shows the window.
  const sequential = {
    ...inkBounds,
    revision: 3,
    strokes: [
      { ...ink.stroke(ink.command("画横线"), 10, inkBounds), durationMs: 300 },
      { ...ink.stroke(ink.command("画箭头"), 11, inkBounds), durationMs: 180 },
    ],
    play: [10, 11],
  };
  await inkRun(
    `handlers.ink(${JSON.stringify(sequential)}); await new Promise(r=>requestAnimationFrame(r)); void 0;`,
  );
  assert.deepEqual(
    await inkRun(
      `[...document.querySelector('#inkStrokes').children].map(n=>n.style.visibility)`,
    ),
    ["hidden", "hidden"],
  );
  assert.equal(
    await inkRun(`sent.some(v=>v[0]==='inkFinished' && v[1].revision===3)`),
    false,
  );
  await inkRun(
    `handlers.inkPlay({revision:3}); await new Promise(r=>setTimeout(r,100)); void 0;`,
  );
  assert.deepEqual(
    await inkRun(
      `[...document.querySelector('#inkStrokes').children].map(n=>n.style.visibility)`,
    ),
    ["visible", "hidden"],
  );
  assert.equal(
    await inkRun(`document.querySelector('#inkTip').style.visibility`),
    "visible",
  );
  await inkRun(
    `await new Promise(r=>setTimeout(r,650)); handlers.inkPlay({revision:3}); void 0;`,
  );
  assert.equal(
    await inkRun(
      `sent.filter(v=>v[0]==='inkFinished' && v[1].revision===3).length`,
    ),
    1,
  );
  assert.deepEqual(
    await inkRun(
      `[...document.querySelector('#inkStrokes').children].map(n=>n.dataset.complete)`,
    ),
    ["true", "true"],
  );
  const { artwork } = require("../app/ink-art");
  const tree = {
    ...inkBounds,
    revision: 4,
    strokes: artwork({ kind: "tree" }, inkBounds).map((s, i) => ({
      ...s,
      id: 20 + i,
    })),
  };
  await inkRun(`handlers.ink(${JSON.stringify(tree)}); handlers.inkPlay({revision:4}); await new Promise(r=>setTimeout(r,80));
    handlers.ink({width:640,height:400,revision:5,strokes:[],play:[]});
    handlers.ink(${JSON.stringify(tree)}); handlers.inkPlay({revision:4}); await new Promise(r=>setTimeout(r,400)); void 0;`);
  assert.equal(
    await inkRun(`document.querySelector('#inkStrokes').childElementCount`),
    0,
  );
  assert.equal(
    await inkRun(`sent.some(v=>v[0]==='inkFinished' && v[1].revision===4)`),
    false,
  );
  await inkCDP("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  tree.revision = 6;
  await inkRun(
    `handlers.ink(${JSON.stringify(tree)}); handlers.inkPlay({revision:6}); void 0;`,
  );
  assert.equal(
    await inkRun(
      `sent.filter(v=>v[0]==='inkFinished' && v[1].revision===6).length`,
    ),
    1,
  );
  assert.equal(
    await inkRun(`document.querySelectorAll('#inkStrokes path').length`),
    tree.strokes.length,
  );
  assert.equal(
    await inkRun(`document.querySelector('#inkTip').style.visibility`),
    "hidden",
  );
  assert.equal(
    await inkRun(`document.querySelectorAll('.twinkle').length > 0`),
    true,
  );
  assert.equal(
    await inkRun(
      `getComputedStyle(document.querySelector('.twinkle')).animationName`,
    ),
    "none",
  );
  const previewDir = process.env.ANYDIVE_INK_PREVIEW_DIR;
  const captureInk = async (name) => {
    if (!previewDir) return;
    fs.mkdirSync(previewDir, { recursive: true });
    await inkRun(`document.body.style.background='#101928'; void 0;`);
    const shot = await inkCDP("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(
      path.join(previewDir, name + ".png"),
      Buffer.from(shot.data, "base64"),
    );
  };
  await captureInk("tree");
  const letters = {
    ...inkBounds,
    revision: 7,
    strokes: artwork({ kind: "letters", text: "Hello AnyDive" }, inkBounds).map(
      (s, i) => ({ ...s, id: 100 + i }),
    ),
  };
  await inkRun(
    `handlers.ink(${JSON.stringify(letters)}); handlers.inkPlay({revision:7}); void 0;`,
  );
  assert.equal(
    await inkRun(`document.querySelectorAll('#inkStrokes text').length`),
    0,
  );
  assert.equal(
    await inkRun(`document.querySelectorAll('#inkStrokes path').length`),
    letters.strokes.length,
  );
  await inkCDP("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });
  await inkRun(`handlers.inkFade({revision:6,groups:[0]}); void 0;`);
  assert.equal(await inkRun(`document.querySelectorAll('.fading').length`), 0);
  await inkRun(`handlers.inkFade({revision:7,groups:[0]}); void 0;`);
  assert.equal(
    await inkRun(`document.querySelectorAll('.fading').length`),
    letters.strokes.length,
  );
  await inkRun(`await new Promise(r=>setTimeout(r,500)); void 0;`);
  assert.equal(
    await inkRun(`getComputedStyle(document.querySelector('.fading')).opacity`),
    "0",
  );
  await captureInk("letters");
  await inkRun(
    `handlers.ink({...${JSON.stringify(letters)},revision:8,strokes:[{id:1,shape:'path',color:'red',path:[['M',0,0],['L',10000,0]]}]}); void 0;`,
  );
  assert.equal(
    await inkRun(`document.querySelectorAll('#inkStrokes path').length`),
    letters.strokes.length,
  );
  console.log(
    "production SVG: sequential paths, start/finish ACKs, cancellation, reduced motion, tree and vector lettering: passed",
  );
  // Exact standalone PiP renderer, real JPEG decode and ACK; no new camera.
  const { targetId: pipTarget } = await send("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId: pipSession } = await send("Target.attachToTarget", {
    targetId: pipTarget,
    flatten: true,
  });
  const pipCDP = (method, params) => send(method, params, pipSession);
  const pipRun = async (expression) => {
    const r = await pipCDP("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      replMode: true,
    });
    if (r.exceptionDetails)
      throw Error(
        r.exceptionDetails.exception?.description || r.exceptionDetails.text,
      );
    return r.result.value;
  };
  await pipCDP("Page.enable");
  const { frameTree: pipTree } = await pipCDP("Page.getFrameTree");
  const pipHTML = fs
    .readFileSync(path.join(root, "camera-pip.html"), "utf8")
    .replace(
      /<meta[\s\S]*?http-equiv="Content-Security-Policy"[\s\S]*?\/>/u,
      "",
    )
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gu, "")
    .replace(
      /<link rel="stylesheet" href="([^"]+)"\s*\/>/gu,
      (_, file) =>
        "<style>" + fs.readFileSync(path.join(root, file), "utf8") + "</style>",
    );
  await pipCDP("Page.setDocumentContent", {
    frameId: pipTree.frame.id,
    html: pipHTML,
  });
  await pipRun(
    `const sent=[],handlers={};const anydive={on:(n,f)=>handlers[n]=f,send:(...v)=>sent.push(v),invoke:async(...v)=>sent.push(v)}; void 0;`,
  );
  const pipSource = fs.readFileSync(path.join(root, "camera-pip.html"), "utf8");
  for (const match of pipSource.matchAll(/<script src="([^"]+)"><\/script>/gu))
    await pipRun(fs.readFileSync(path.join(root, match[1]), "utf8"));
  await pipRun(
    `const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;
    const texture=canvas.getContext('2d');let seed=17;
    for(let y=0;y<180;y+=4)for(let x=0;x<320;x+=4){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const c=40+(seed%180);texture.fillStyle='rgb('+c+','+c+','+c+')';texture.fillRect(x,y,4,4);
    }
    const jpeg=canvas.toDataURL('image/jpeg');handlers.cameraPipFrame({epoch:2,sequence:1,image:jpeg});await new Promise(r=>setTimeout(r,70));void 0;`,
  );
  assert.deepEqual(await pipRun(`sent`), [
    ["cameraPipAck", { epoch: 2, sequence: 1 }],
  ]);
  await pipRun(
    `handlers.cameraPipFrame({epoch:2,sequence:2,image:jpeg});handlers.cameraPipFrame({epoch:1,sequence:50,image:jpeg});handlers.cameraPipFrame({epoch:2,sequence:2,image:jpeg});void 0;`,
  );
  assert.equal(await pipRun(`sent.length`), 2);
  await pipRun(
    `handlers.cameraPipHint({revision:1,markerId:1,image:jpeg,width:320,height:180,box:[100,200,300,400],shape:'box'});
    for(let i=0;i<40&&!document.querySelector('#hint rect');i++)await new Promise(r=>setTimeout(r,25));void 0;`,
  );
  assert.equal(
    await pipRun(
      `!document.querySelector('#hint').hidden && !document.querySelector('#label').hidden`,
    ),
    true,
  );
  assert.equal(
    await pipRun(
      `document.querySelector('#hint rect').getAttribute('width') !== null`,
    ),
    true,
  );
  await pipRun(`await new Promise(r=>setTimeout(r,2700));void 0;`);
  assert.equal(await pipRun(`document.querySelector('#hint').hidden`), true);
  await pipRun(`document.querySelector('#close').click();void 0;`);
  assert.deepEqual(await pipRun(`sent.at(-1)`), [
    "cameraPip",
    { action: "close" },
  ]);
  console.log(
    "standalone PiP renderer: JPEG/identical-frame ACKs, epoch rejection, live marker TTL and close-only action: passed",
  );
  // Run the exact production DOM collector against a real renderer, using
  // a lexical test URL instead of a network request or a signed-in profile.
  const collector = require("../app/browser-dom").collectBrowserDom.toString();
  const markup = `<h1>Example page</h1><a href="/next?token=secret#private">Next link</a>
    <button disabled>Disabled button</button><button aria-label="Menu">...</button>
    <input value="INPUT_SECRET"><input type="password" value="PASSWORD_SECRET">
    <textarea>TEXTAREA_SECRET</textarea><div contenteditable>EDITOR_SECRET</div>
    <div hidden>HIDDEN_SECRET</div><div style="opacity:0"><span>TRANSPARENT_SECRET</span></div>
    <div style="display:none">DISPLAY_SECRET</div><div style="position:absolute;top:9999px">OFFSCREEN_SECRET</div>
    <p>Visible article</p><iframe srcdoc="FRAME_SECRET"></iframe>`;
  await inkRun(`document.body.innerHTML=${JSON.stringify(markup)}; void 0;`);
  const collected = await inkRun(
    `JSON.parse((function(location) { return (${collector})(); })({protocol:'https:',href:'https://example.test/page?private=yes'}))`,
  );
  assert.match(collected.text, /Visible article/);
  assert.doesNotMatch(JSON.stringify(collected), /SECRET|secret|private/);
  assert.equal(collected.url, "https://example.test/page");
  assert(
    collected.controls.some(
      (c) => c.label === "Next link" && c.href === "https://example.test/next",
    ),
  );
  assert(
    collected.controls.some((c) => c.label === "Disabled button" && c.disabled),
  );
  assert.equal(
    await inkRun(
      `(function(location) { return (${collector})(); })({protocol:'file:',href:'file:///private'})`,
    ),
    "",
  );
  console.log(
    "production browser DOM: visible labels, input/editable/private URL filtering, read-only bounded collection: passed",
  );
}
verify()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    clearTimeout(deadline);
    const stopped = require("node:events").once(child, "exit");
    child.kill();
    await stopped;
    fs.rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });
