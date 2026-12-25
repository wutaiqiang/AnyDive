const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");
const { setImmediate: tick } = require("node:timers/promises");

function desktop(t, { probability = 0.9 } = {}) {
  const handlers = new Map();
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, handler) => handlers.set(name, handler);
  const calls = [];
  const shortcutEvents = [];
  const ui = [];
  const mainPath = require.resolve("../app/main");
  const mainRequire = createRequire(mainPath);
  const stubs = {
    "node:fs": { ...fs, writeFileSync() {} },
    electron: {
      ipcMain,
      app: {
        requestSingleInstanceLock: () => false,
        quit() {},
        on() {},
        isPackaged: false,
        getPath: () => "/tmp",
        getAppPath: () => "/tmp",
      },
      screen: {
        getPrimaryDisplay: () => ({
          id: 1,
          bounds: { x: 0, y: 0, width: 1000, height: 1000 },
          scaleFactor: 1,
        }),
        getAllDisplays: () => [],
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      },
      desktopCapturer: { getSources: async () => [] },
      systemPreferences: {
        getMediaAccessStatus: () => "granted",
        askForMediaAccess: async () => true,
        isTrustedAccessibilityClient: () => true,
      },
      safeStorage: { isEncryptionAvailable: () => false },
      globalShortcut: {
        isRegistered: () => false,
        register: (key) => {
          shortcutEvents.push(["register", key]);
          return true;
        },
        unregister: (key) => shortcutEvents.push(["unregister", key]),
      },
      session: {},
      powerMonitor: {},
      shell: { openExternal: async () => {} },
      clipboard: {},
      Menu: {},
      Tray: class {
        setToolTip() {}
        setContextMenu() {}
      },
      nativeImage: {
        createFromDataURL: () => ({ isEmpty: () => true }),
        createFromPath: () => ({ resize: () => ({}) }),
      },
      dialog: {},
      BrowserWindow: class {},
    },
    "./screen-ink-window": {
      ScreenInkWindow: class {
        apply(request) {
          calls.push(["ink", request]);
        }
        cancelPending() {
          calls.push(["ink-cancel"]);
        }
        clear() {}
        close() {}
      },
    },
    "./native": {},
    "./linux": { linux: () => ({}) },
    "./controls/platform": {
      platformAccess: () => ({ close() {}, run: async () => [] }),
    },
    "./controls/review": {
      approve: async () => true,
      patchMatches: () => true,
      reviewing: () => false,
      reviewCount: () => 0,
    },
    "./silero": {
      Silero: {
        create: async () => ({ score: async () => probability, close() {} }),
      },
    },
    "./mac-speech": {
      MacSpeech: class {
        constructor() {
          this.ready = Promise.resolve({ onDevice: true });
        }
        begin() {}
        audio() {
          return true;
        }
        end() {}
        cancel() {}
        close() {}
      },
      appleSpeechReadiness: () => ({ info: { locale: "zh-CN" }, error: "" }),
      macSpeechRomanize: () => [],
    },
  };
  const context = vm.createContext({
    require: (id) => (Object.hasOwn(stubs, id) ? stubs[id] : mainRequire(id)),
    process: { platform: "darwin", argv: [], env: {}, on() {} },
    __dirname: path.dirname(mainPath),
    Buffer,
    AbortController,
    AbortSignal,
    fetch: async () =>
      assert.fail("Unexpected network request in desktop test"),
    performance,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    URL,
    TextEncoder,
    TextDecoder,
  });
  vm.runInContext(
    fs.readFileSync(mainPath, "utf8") +
      `
    let streamToken = {};
    globalThis.harness = {
      initialize(window, client, prefs) {
        bar = window; live = client; config = prefs;
        tray = { setToolTip() {}, setContextMenu() {} };
      },
      setBusy(value) { busy = value; },
      setGame(value) { gameMode = value; },
      setPreview(value) { config.dryRun = value; },
      callDrawingState(enable = false) {
        if (enable) { callMode = true; cameraOn = true; callAssist = true; }
        return { callMode, cameraOn, callAssist };
      },
      setEarlyVoice(value) { config.earlyVoice = value; },
      drawSurface(surface, active = true) {
        callMode = active;
        showFestive("tree", surface);
        clearTimeout(clearFestiveTimer);
        return festive?.surface;
      },
      async submittedScope(speaker, assist = false) {
        callMode = true; callAssist = assist; allowOthers = true;
        live.pilot.env.speaker = { id: "previous-speaker" };
        live.pilot.goalScope = ({ speakerId }) => assist ? "desktop" : "call:1:" + speakerId;
        await submit("描述一下现在的情况", {}, speaker);
        return harness.current?.scope;
      },
      sender() { return { sender: bar.webContents, senderFrame: bar.webContents.mainFrame }; },
      question(value) { return questions.ask(value); },
      cancelQuestion() { questions.cancel(); },
      pendingQuestion() { return questions.pending; },
      stubSystemVoices(say) {
        narrator.availableVoices = async () => [{ name: "Tingting", locale: "zh-CN" }, { name: "Samantha", locale: "en-US" }];
        narrator.say = async (text, rate, options) => say({ text, rate, options });
      },
      setBleed(value) {
        bleed.measure = () => ({ bleed: value, score: value ? 1 : 0, playing: value });
        systemAudio = value ? { running: true, now: () => 0 } : null;
      },
      setSpeaking(value) {
        speechTurn.current = value ? {} : null;
        speechTurn.reply = value ? "好的，这是测试回答。" : "";
      },
      play(audio) { return playback.play(audio, new AbortController().signal); },
      playbackState: () => ({ ducked: playback.ducked, id: playback.pending?.id }),
      setOwner(value, final = value) {
        ownerGateInstance = {
          threshold: 0.34,
          clear() {}, beginUtterance() {}, start() {}, setSampleRate() {}, push() {},
          sync: () => value,
          verdict: async () => final,
        };
      },
      async screenReference({ active = true, assist = false, camera = false, allowed = true, lane = "screen" } = {}) {
        callMode = active; callAssist = assist; cameraOn = camera;
        systemPreferences.getMediaAccessStatus = () => allowed ? "granted" : "denied";
        const captures = [], stops = [], references = [];
        visualLanes.display = () => null;
        visualLanes.select = () => {};
        visualLanes.frame = async (source, region, signal, analyze, options) => {
          captures.push(source);
          if (options?.source) references.push(options.source);
          return { meta: { lane: source }, images: ["frame"] };
        };
        visualLanes.stop = (source) => stops.push(source);
        const frame = await pilotEnvironment(() => {}).secondaryFrame(new AbortController().signal, { lane });
        return { frame, captures, stops, references };
      },
      changeCall: (next) => setCall(next),
      callSnapshot: () => ({ ...callState(), revision: displayRevision }),
      configureCallContext({ assist = false, camera = false } = {}, onSemantic = () => {}) {
        callMode = true; callAssist = assist; cameraOn = camera;
        voice = true;
        live.pilot.listening = true;
        screenSemantic = { stop: () => onSemantic("stop"), start: () => onSemantic("start") };
        visualLanes.stop = (lane) => onSemantic("stop:" + lane);
      },
      cameraPermission(promise) {
        systemPreferences.getMediaAccessStatus = () => "not-determined";
        systemPreferences.askForMediaAccess = () => promise;
      },
      async gestureAnswer({ assist = false, camera = true, mode = true, options = ["A", "B"] } = {}) {
        callMode = true; callAssist = assist; cameraOn = camera; gestureMode = mode;
        resetGesture();
        let answered = null;
        const pending = questions.ask({ question: "Choose", options }).then((value) => { answered = value; }, () => {});
        gestureLane.detect = async () => ({ hands: [{ gesture: "two", confidence: 0.95 }] });
        gestureLane.intervalMs = 0;
        const context = gestureContext();
        if (context) {
          await gestureLane.offer("image", {}, context);
          await gestureLane.offer("image", {}, context);
        }
        const armed = gestureView().armed;
        questions.cancel();
        await pending;
        return { answered, armed, admitted: !!context };
      },
      replyClient() {
        live = null;
        config.recordHistory = false;
        sessionKey = "test-only-key";
        return connect(sessionKey);
      },
      replySpeech(push, say) {
        config.speakReplies = true;
        speechTurn.sayStream = () => ({ push, end: async (text) => push(text), cancel() {} });
        speechTurn.say = async (text) => say(text);
      },
      pushReply: (text) => pushReplyStream(text, streamToken),
      finishReply: (text) => finishReplyStream(text, streamToken),
      cancelReply: () => cancelReplyStream(),
      newReply: () => { streamToken = {}; },
      readReply: (text) => readReply(text),
      speaking: () => speechTurn.speaking,
      callbacks: () => dictation?.cb,
      dictation: () => dictation,
      state: () => ({ busy, voice, epoch, live: !!live, speakReplies: config.speakReplies }),
      submit,
      seedTranscript(text) { voiceTurnGate.accept(text); },
      recordDiagnostics(rows) { diagnostics = { enabled: true, record: (event, values) => rows.push({event, ...values}) }; },
      setReplies(enabled) { setSpeakReplies(enabled, "stop-button"); },
      setOthers(value) { allowOthers = value; },
      close() { dictation?.close(); },
    };
  `,
    context,
  );
  const fake = {
    pilot: {
      pending: false,
      run: null,
      env: {},
      listen() {},
      speaking() {
        calls.push("speaking");
      },
      abortPreview() {},
      invalidateVisualContext() {
        calls.push("visual-invalidated");
        this.run?.abort();
      },
      clearSpeechFrame() {},
      candidate() {},
    },
    interrupt() {
      calls.push("interrupt");
    },
    ask(text) {
      calls.push(["ask", text]);
      return Promise.resolve();
    },
    fail(message) {
      calls.push(["fail", message]);
    },
    close() {},
  };
  const harness = context.harness;
  harness.initialize(
    {
      isDestroyed: () => false,
      isFocused: () => false,
      isVisible: () => true,
      webContents: { send: (...args) => ui.push(args) },
    },
    fake,
    {
      provider: "deepseek",
      deepseekRealtime: true,
      appleSpeech: true,
      autoVisionProvider: "DeepSeek",
      pilotVision: { host: "direct", model: "deepseek-flash" },
      dryRun: false,
      earlyVoice: false,
      speakReplies: false,
    },
  );
  return {
    handlers,
    ipcMain,
    calls,
    shortcutEvents,
    ui,
    fake,
    harness,
    async voice() {
      const result = await handlers.get("voice")(harness.sender(), false);
      t.after(() => harness.close());
      return result;
    },
    async audio() {
      ipcMain.emit("audio", null, Buffer.alloc(960));
      await harness.dictation().serial;
    },
  };
}

test("voice onset keeps a running task alive; only a finalized transcript interrupts and submits", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  assert.ok(cb, "dictation callbacks exist");
  f.harness.setBusy(true);
  f.fake.pilot.run = {};
  f.calls.length = 0;
  await f.audio();
  await f.audio();
  assert.deepEqual(f.calls, ["speaking"]);
  assert.equal(f.harness.state().busy, true);
  cb.final("暂停视频", {});
  await tick();
  assert.deepEqual(f.calls, ["speaking", "interrupt", ["ask", "暂停视频"]]);
  assert.equal(f.harness.state().busy, true);
  assert.equal(f.harness.state().voice, true);
});

test("partial app instructions never launch outside the final commit path, even with legacy earlyVoice enabled", async (t) => {
  const f = desktop(t);
  f.harness.setEarlyVoice(true);
  await f.voice();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  const cb = f.harness.callbacks();
  assert.equal(
    cb.early,
    undefined,
    "no partial side-effect callback is installed",
  );
  cb.begin({ first: true });
  cb.caption("打开浏览器");
  cb.caption("不，打开微信然后找张三");
  assert(!f.calls.some((call) => Array.isArray(call)));
  await cb.final("打开微信然后找张三", {});
  await tick();
  assert.deepEqual(f.calls.filter(Array.isArray), [
    ["ask", "打开微信然后找张三"],
  ]);
});

test("an unclear transcript during a task does not end the task", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setBusy(true);
  f.fake.pilot.run = {};
  f.calls.length = 0;
  f.ui.length = 0;
  await cb.issue("", {}, { reason: "Empty transcript." });
  assert.deepEqual(f.calls, []);
  assert.equal(f.harness.state().busy, true);
  assert.deepEqual(
    f.ui.filter(([, name]) => name === "status"),
    [],
  );
});

test("an unclear transcript while idle still reports the problem", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setBusy(false);
  f.calls.length = 0;
  f.ui.length = 0;
  await cb.issue("", {}, { reason: "Empty transcript." });
  assert.deepEqual(f.calls, []);
  const status = f.ui.filter(([, name]) => name === "status").at(-1);
  assert.match(String(status?.[2]), /Empty transcript/);
});

test("speech onset while idle only reports listening and does not interrupt", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setBusy(false);
  f.calls.length = 0;
  f.ui.length = 0;
  cb.begin({ first: true });
  assert.deepEqual(f.calls, ["speaking"]);
  assert.equal(
    f.ui.some(([, name, text]) => name === "status" && /Listening/.test(text)),
    true,
  );
});

test("video sound heard through the speakers is not executed as a command", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setBusy(true);
  f.fake.pilot.run = {};
  f.calls.length = 0;
  f.harness.setBleed(true);
  cb.final("暂停视频", {});
  await tick();
  assert.deepEqual(f.calls, []);
  assert.equal(f.harness.state().busy, true);
  f.harness.setBleed(false);
  cb.final("暂停视频", {});
  await tick();
  assert.deepEqual(f.calls, ["interrupt", ["ask", "暂停视频"]]);
});

test("owner onset and partial dim narration; final cancels it", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setBusy(false);
  f.harness.setSpeaking(true);
  assert.equal(f.harness.speaking(), true);
  cb.begin({ first: true });
  await new Promise((resolve) => setTimeout(resolve, 170));
  assert.equal(
    f.harness.speaking(),
    true,
    "identity without semantics is not a stop command",
  );
  cb.caption("选第二个");
  assert.equal(f.harness.speaking(), true);
  await cb.final("选第二个", {});
  assert.equal(f.harness.speaking(), false);
  assert.equal(f.harness.state().voice, true);
});

test("narration survives speaker bleed and a cancelled VAD blip", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setBusy(false);
  f.harness.setSpeaking(true);
  f.harness.setBleed(true);
  cb.begin({ first: true });
  await new Promise((resolve) => setTimeout(resolve, 170));
  assert.equal(
    f.harness.speaking(),
    true,
    "a video in the room does not barge in",
  );
  f.harness.setBleed(false);
  cb.begin({ first: true });
  cb.level(0.1);
  await new Promise((resolve) => setTimeout(resolve, 170));
  assert.equal(f.harness.speaking(), true, "a dropped VAD cancels barge-in");
});

test("unknown and guest voices cannot truncate narration at VAD, partial or final", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  for (const owner of [
    { known: false, owner: true, score: 0, reason: "short" },
    { known: true, owner: false, score: 0.1, reason: "mismatch" },
  ]) {
    f.harness.setOwner(owner);
    f.harness.setSpeaking(true);
    cb.begin({ first: true });
    await new Promise((resolve) => setTimeout(resolve, 170));
    cb.caption("暂停视频");
    await cb.final("暂停视频", {});
    assert.equal(f.harness.speaking(), true);
  }
  assert(!f.calls.some((call) => call === "interrupt"));
});

test("reply synthesis continues while dictation retains an echo group", async (t) => {
  const f = desktop(t);
  await f.voice();
  const chunks = [],
    replies = [];
  f.harness.replySpeech(
    (text) => chunks.push(text),
    (text) => replies.push(text),
  );
  f.harness.dictation().active = true;
  f.harness.dictation().group = {};
  assert.equal(f.harness.pushReply("第一句话。"), true);
  f.harness.pushReply("第一句话。第二句话。");
  f.harness.finishReply("第一句话。第二句话。完整结尾。");
  await tick();
  assert.equal(chunks.at(-1), "第一句话。第二句话。完整结尾。");
  f.harness.readReply("完整回复。");
  await tick();
  assert.deepEqual(replies, ["完整回复。"]);
});

test("a cancelled spoken reply cannot restart on a late DeepSeek delta; the next reply can stream", async (t) => {
  const f = desktop(t);
  await f.voice();
  const chunks = [];
  f.harness.replySpeech(
    (text) => chunks.push(text),
    () => {},
  );
  assert.equal(f.harness.pushReply("旧回答。"), true);
  f.harness.cancelReply();
  assert.equal(f.harness.pushReply("旧回答还在流式输出。"), false);
  f.harness.finishReply("过期的最终答案。");
  assert.deepEqual(chunks, ["旧回答。"]);
  f.harness.newReply();
  assert.equal(f.harness.pushReply("新的回答。"), true);
  assert.deepEqual(chunks, ["旧回答。", "新的回答。"]);
});

test("a final waiting for voice identity cannot submit after the next utterance starts", async (t) => {
  const f = desktop(t);
  await f.voice();
  const delayed = Promise.withResolvers();
  f.harness.setOwner(delayed.promise);
  const cb = f.harness.callbacks();
  const old = cb.final("打开微信", {});
  cb.begin({ first: true, preRollMs: 100 });
  delayed.resolve({ known: true, owner: true, score: 0.9 });
  await old;
  assert(!f.calls.some((call) => Array.isArray(call) && call[0] === "ask"));
  assert.equal(f.harness.state().voice, true);
});

test("pure calls may fetch a permission-gated one-shot screen reference without enabling assist", async (t) => {
  const f = desktop(t);
  const result = await f.harness.screenReference();
  assert.equal(result.frame.meta.lane, "screen");
  assert.equal(result.captures.join(), "screen");
  assert.equal(
    result.stops.length,
    0,
    "one-shot cleanup must not stop the shared lane",
  );
  assert.equal(result.references.length, 1);
  assert.equal(
    result.references[0].api,
    null,
    "no process-wide native capture stream",
  );
  assert.equal(
    result.references[0].display,
    null,
    "private snapshot resource was released",
  );
  for (const options of [
    { allowed: false },
    { active: false },
    { lane: "camera", camera: true },
  ]) {
    const blocked = await f.harness.screenReference(options);
    assert.equal(blocked.frame, null);
    assert.equal(blocked.captures.length, 0);
  }
});

test("main admits stable VLM choices only for current conversational questions", async (t) => {
  const f = desktop(t);
  const choice = await f.harness.gestureAnswer();
  assert.equal(choice.answered, "B");
  for (const options of [
    { assist: true },
    { camera: false },
    { options: [] },
  ]) {
    const blocked = await f.harness.gestureAnswer(options);
    assert.equal(blocked.answered, null);
    assert.equal(blocked.armed, false);
  }
  const implicit = await f.harness.gestureAnswer({ mode: false });
  assert.equal(
    implicit.answered,
    "B",
    "a pending conversational choice may arm gestures",
  );
});

test("owner feedback keeps streaming narration and does not submit a replacement goal", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  for (const text of ["嗯", "对", "继续说", "你接着讲", "go on"]) {
    f.harness.setSpeaking(true);
    cb.begin({ first: true });
    cb.caption(text);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(f.harness.speaking(), true, text);
    await cb.final(text, {});
    assert.equal(f.harness.speaking(), true, text + " final");
  }
  assert(!f.calls.some((call) => call === "interrupt" || Array.isArray(call)));
});

test("a partial waiting for owner identity dims later, and cancels only on final", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setSpeaking(true);
  f.harness.setOwner({ known: false, owner: true, score: 0, reason: "short" });
  cb.begin({ first: true });
  cb.caption("选第二个");
  assert.equal(f.harness.speaking(), true);
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(f.harness.speaking(), true);
  await cb.final("选第二个", {});
  assert.equal(f.harness.speaking(), false);
});

test("installed voice list and preview are sender-gated and never interrupt active speech", async (t) => {
  const f = desktop(t);
  const spoken = [];
  f.harness.stubSystemVoices((row) => spoken.push(row));
  const sender = f.harness.sender();
  assert.equal((await f.handlers.get("systemVoices")(sender)).length, 2);
  await assert.rejects(f.handlers.get("systemVoices")({}), /Unavailable/);
  await f.handlers.get("previewVoice")(sender, { voice: "Tingting", rate: 1 });
  assert.equal(spoken[0].options.voice, "Tingting");
  assert.match(spoken[0].text, /你好/);
  await assert.rejects(
    f.handlers.get("previewVoice")(sender, { voice: "not-installed" }),
    /No installed/,
  );
  f.harness.setSpeaking(true);
  await assert.rejects(
    f.handlers.get("previewVoice")(sender, { voice: "Samantha" }),
    /Finish the current/,
  );
  await f.handlers.get("previewVoice")(sender, { stop: true });
  assert.equal(
    f.harness.speaking(),
    true,
    "stop preview must not stop another producer",
  );
});

test("an utterance begun before a new question cannot silently answer that new question", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setSpeaking(true);
  const cb = f.harness.callbacks();
  cb.begin({ first: true });
  const waiting = f.harness
    .question({ question: "继续吗？", options: ["好的", "取消"] })
    .catch(() => {});
  cb.caption("好的");
  await cb.final("好的", {});
  assert.equal(f.harness.speaking(), true);
  assert(f.harness.pendingQuestion());
  f.harness.cancelQuestion();
  await waiting;
});

test("intent scope uses the admitted speaker, never the previous turn's projection", async (t) => {
  const f = desktop(t);
  assert.equal(
    await f.harness.submittedScope({ id: "guest-2", role: "guest" }),
    "call:1:guest-2",
  );
  assert.equal(await f.harness.submittedScope(undefined), "call:1:owner");
  assert.equal(
    await f.harness.submittedScope({ id: "owner", role: "owner" }, true),
    "desktop",
  );
});

test("drawing defaults to the screen even in a call; the call surface requires an explicit choice", (t) => {
  const f = desktop(t);
  assert.equal(f.harness.drawSurface(undefined), "screen");
  assert.equal(f.harness.drawSurface("auto"), "screen");
  assert.equal(f.harness.drawSurface("screen"), "screen");
  assert.equal(f.harness.drawSurface("call"), "call");
  assert.equal(f.harness.drawSurface("call", false), "screen");
});

test("call camera and assist transitions share one invalidation boundary", async (t) => {
  const f = desktop(t),
    semantics = [];
  f.harness.configureCallContext({}, (event) => semantics.push(event));
  f.fake.pilot.run = new AbortController();
  await f.harness.changeCall({ assist: true });
  assert.equal(f.fake.pilot.run.signal.aborted, true);
  assert.equal(f.harness.callSnapshot().assist, true);
  assert.equal(f.harness.callSnapshot().revision, 1);
  assert.deepEqual(f.calls, ["visual-invalidated", "interrupt"]);
  assert.deepEqual(semantics, ["stop", "start"]);
  f.calls.length = 0;
  semantics.length = 0;
  await f.harness.changeCall({ assist: true });
  assert.deepEqual(f.calls, [], "a no-op UI poll must not interrupt a turn");
  await f.harness.changeCall({ assist: false });
  assert.deepEqual(f.calls, ["visual-invalidated", "interrupt"]);
  assert.deepEqual(semantics, ["stop", "stop:screen"]);
  f.calls.length = 0;
  await f.harness.changeCall({ camera: true });
  assert.equal(f.harness.callSnapshot().camera, true);
  assert.deepEqual(f.calls, ["visual-invalidated", "interrupt"]);
  f.calls.length = 0;
  await f.harness.changeCall({ camera: false });
  assert.deepEqual(f.calls, ["visual-invalidated", "interrupt"]);
});

test("late camera permission cannot reopen a hung-up call", async (t) => {
  const f = desktop(t),
    permission = Promise.withResolvers();
  f.harness.cameraPermission(permission.promise);
  const entering = f.harness.changeCall({ active: true, camera: true });
  await tick();
  await f.harness.changeCall({ active: false });
  permission.resolve(true);
  await entering;
  assert.equal(f.harness.callSnapshot().active, false);
  assert.equal(f.harness.callSnapshot().camera, false);
  assert.equal(f.harness.callSnapshot().revision, 0);
});

test("visual mode changes stop completed narration and drop old ASR finals without disabling new speech", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.configureCallContext();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  const cb = f.harness.callbacks();
  cb.begin({ first: true });
  f.harness.setSpeaking(true);
  await f.harness.changeCall({ assist: true });
  assert.equal(
    f.harness.speaking(),
    false,
    "playback may outlive the model request",
  );
  f.calls.length = 0;
  cb.caption("暂停视频");
  await cb.final("暂停视频", {});
  await tick();
  assert.deepEqual(f.calls, []);
  cb.begin({ first: true });
  await cb.final("暂停视频", {});
  await tick();
  assert(
    f.calls.some(
      (call) =>
        Array.isArray(call) && call[0] === "ask" && call[1] === "暂停视频",
    ),
  );
});

test("main done finalizes streamed speech only with its producer token", async (t) => {
  const f = desktop(t);
  await f.voice();
  const client = f.harness.replyClient();
  t.after(() => client.close());
  const chunks = [];
  f.harness.replySpeech(
    (text) => chunks.push(text),
    () => assert.fail("duplicate non-streamed playback"),
  );
  const first = {};
  assert.equal(client.streamReply("第一句。", first), true);
  // Unlike Pilot's normal path, this producer delegates finalization to done.
  client.done("第一句完整回答。", {
    kind: "answer",
    streamed: true,
    replyToken: first,
  });
  assert.deepEqual(chunks, ["第一句。", "第一句完整回答。"]);
  client.done("重复结束", { streamed: true, replyToken: first });
  assert.equal(chunks.length, 2);
  const second = {};
  assert.equal(client.streamReply("第二句。", second), true);
  client.done("旧结果", { streamed: true, replyToken: first });
  client.done("缺少所有权", { streamed: true });
  assert.equal(chunks.length, 3);
  client.done("第二句完整回答。", { streamed: true, replyToken: second });
  assert.deepEqual(chunks, [
    "第一句。",
    "第一句完整回答。",
    "第二句。",
    "第二句完整回答。",
  ]);
});

for (const assist of [null, false, true])
  test(`stop interrupts only this turn and preserves the next spoken turn (${assist})`, async (t) => {
    const f = desktop(t);
    await f.voice();
    if (assist !== null) f.harness.configureCallContext({ assist });
    const cb = f.harness.callbacks(),
      session = f.harness.dictation();
    f.harness.setOwner({ known: true, owner: true, score: 0.9 });
    const said = [];
    f.harness.replySpeech(
      (text) => said.push(text),
      (text) => said.push(text),
    );
    f.harness.setSpeaking(true);
    f.harness.setBusy(true);
    cb.caption("别说了");
    await cb.final("别说了", {});
    assert.equal(f.harness.state().voice, true);
    assert.equal(f.harness.state().speakReplies, true);
    assert.equal(f.harness.state().busy, false);
    assert.equal(f.harness.dictation(), session);
    await cb.final("介绍一下这张图片", {});
    await tick();
    assert.ok(
      f.calls.some(
        (row) => Array.isArray(row) && row[1] === "介绍一下这张图片",
      ),
    );
    f.harness.pushReply("这是下一轮回复。");
    await f.harness.finishReply("这是下一轮回复。");
    assert.ok(said.includes("这是下一轮回复。"));
  });

test("stopping a pending question keeps ASR alive", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  const pending = f.harness
    .question({ question: "选哪个？", options: ["A", "B"] })
    .catch(() => {});
  await f.harness.callbacks().final("停止当前回复", {});
  await pending;
  assert.equal(f.harness.pendingQuestion(), null);
  assert.equal(f.harness.state().voice, true);
});

test("an admitted guest cannot interrupt, change settings, or execute a local shortcut", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.configureCallContext({ assist: true });
  f.harness.setOthers(true);
  const guest = { id: "profile-1", role: "guest" };
  f.harness.replySpeech(
    () => {},
    () => {},
  );
  f.harness.setBusy(true);
  await f.harness.submit("挂断", {}, guest);
  assert.equal(f.harness.callSnapshot().active, true);
  assert.equal(f.harness.state().busy, true);
  f.harness.setBusy(false);
  await f.harness.submit("关闭朗读", {}, guest);
  assert.equal(f.harness.state().speakReplies, true);
  assert.ok(f.calls.some((row) => Array.isArray(row) && row[1] === "关闭朗读"));
});

test("a model-stream failure ends only its turn, leaving listening and later narration alive", async (t) => {
  const f = desktop(t);
  await f.voice();
  const client = f.harness.replyClient();
  const session = f.harness.dictation();
  f.harness.replySpeech(
    () => {},
    () => {},
  );
  client.error("The model stream failed.");
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.state().live, true);
  assert.equal(f.harness.state().speakReplies, true);
  assert.equal(f.harness.dictation(), session);
  assert.equal(f.harness.state().busy, false);
});

test("owner final keeps the reply ducked while identity settles, then stops old audio before asynchronous submit", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  const owner = { known: true, owner: true, score: 0.9 };
  const identity = Promise.withResolvers();
  f.harness.setOwner(owner, identity.promise);
  f.harness.setSpeaking(true);
  const audio = f.harness.play({
    samples: new Float32Array(2400),
    sampleRate: 24000,
  });
  const ended = assert.rejects(audio, { name: "AbortError" });
  const output = () =>
    f.ui
      .filter((row) => row[0] === "ui" && row[1] === "playback")
      .map((row) => row[2]);
  cb.begin({ first: true });
  cb.caption("选第二个");
  cb.level(0.1);
  assert.equal(
    f.harness.playbackState().ducked,
    true,
    "a short pause after words must not unduck",
  );
  const baseline = output().length;
  const final = cb.final("选第二个", {});
  await tick();
  assert.equal(f.harness.speaking(), true);
  assert.equal(f.harness.playbackState().ducked, true);
  assert(
    !output()
      .slice(baseline)
      .some((value) => value.volume === 1 || value.stop),
  );
  assert(!f.calls.some((call) => Array.isArray(call) && call[0] === "ask"));
  let submitted = false;
  f.fake.ask = (text) => {
    assert.equal(text, "选第二个");
    assert(
      output()
        .slice(baseline)
        .some((value) => value.stop),
      "audio stopped before model starts",
    );
    assert(
      !output()
        .slice(baseline)
        .some((value) => value.volume === 1),
      "no full-volume old packet",
    );
    submitted = true;
    // The next request may stay in flight; final() does not wait for it.
    return new Promise(() => {});
  };
  identity.resolve(owner);
  await final;
  await tick();
  await ended;
  assert.equal(submitted, true);
  assert.equal(f.harness.state().voice, true);
});

test("fragment and duplicate finals do not cancel a reply; a complete correction does", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setSpeaking(true);
  cb.begin({ first: true });
  cb.caption("把");
  await cb.final("把", {});
  assert.equal(f.harness.speaking(), true);
  assert(!f.calls.some((call) => call === "interrupt"));
  cb.begin({ first: true });
  cb.caption("第二个选上");
  await cb.final("第二个选上", {});
  assert.equal(f.harness.speaking(), false);
  await tick();
  f.harness.setBusy(false);
  f.harness.setSpeaking(true);
  f.harness.seedTranscript("介绍一下这张图片");
  cb.begin({ first: true });
  cb.caption("介绍一下这张图片");
  const before = f.calls.length;
  await cb.final("介绍一下这张图片", {});
  assert.equal(f.harness.speaking(), true);
  assert.equal(f.calls.length, before);
});

test("abandoned or unclear owner input restores duck without cancelling the old reply", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setSpeaking(true);
  cb.begin({ first: true });
  cb.caption("打开");
  assert.equal(f.harness.playbackState().ducked, true);
  await cb.issue("打开", {}, { reason: "unclear" });
  assert.equal(f.harness.playbackState().ducked, false);
  assert.equal(f.harness.speaking(), true);
  cb.begin({ first: true });
  cb.caption("再说");
  cb.status("Listening…");
  assert.equal(f.harness.playbackState().ducked, false);
  assert.equal(f.harness.speaking(), true);
});

test("rejected echo never poisons deduplication for a later genuine owner instruction", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setSpeaking(true);
  cb.begin({ first: true });
  await cb.final("这是测试回答", {});
  assert.equal(f.harness.speaking(), true);
  assert(!f.calls.some((call) => Array.isArray(call)));
  f.harness.setSpeaking(false);
  cb.begin({ first: true });
  await cb.final("这是测试回答", {});
  await tick();
  assert(
    f.calls.some((call) => Array.isArray(call) && call[1] === "这是测试回答"),
  );
});

test("main diagnostics distinguish muted replies from a temporary interruption without per-token logging", async (t) => {
  const f = desktop(t);
  await f.voice();
  const rows = [];
  f.harness.recordDiagnostics(rows);
  f.harness.replySpeech(
    () => {},
    () => {},
  );
  f.harness.setReplies(false);
  f.harness.pushReply("PRIVATE_REPLY");
  f.harness.pushReply("PRIVATE_REPLY_MORE");
  assert.equal(rows.filter((r) => r.event === "narration").length, 1);
  assert.equal(rows.find((r) => r.event === "narration").reason, "muted");
  assert.equal(
    rows.find((r) => r.event === "speech-preference").speakReplies,
    false,
  );
  f.harness.setReplies(true);
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  await f.harness.callbacks().final("别念了", {});
  await tick();
  const interruption = rows.find((r) => r.event === "turn-interrupt");
  assert.equal(interruption.reason, "user-input");
  assert.equal(interruption.voiceEnabled, true);
  assert.equal(interruption.dictationActive, true);
  assert.equal(interruption.speakReplies, true);
  assert.equal(rows.filter((r) => r.event === "speech-preference").length, 2);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_REPLY/);
});

function gameStub() {
  const events = [];
  const mode = {
    epoch: 1,
    playing: false,
    startPlaying() {
      this.playing = true;
      this.epoch++;
      events.push(["start"]);
    },
    editRules() {
      this.pause("edit-rules");
      this.playing = false;
      events.push(["edit"]);
    },
    session: { rule: { action: "drag", trigger: "continuous", mirror: true } },
    pause(reason) {
      this.epoch++;
      events.push(["pause", reason]);
    },
    preview() {
      this.epoch++;
      events.push(["preview"]);
    },
    close() {
      this.closed = true;
      this.epoch++;
      events.push(["close"]);
    },
    async consult(text) {
      this.pause("new-command");
      return null;
    },
    async executeCommand(value) {
      this.epoch++;
      events.push(["command", value]);
      return true;
    },
  };
  return { mode, events };
}
test("game mode retains dictation and routes text/final owner speech without a Pilot request", async (t) => {
  const f = desktop(t),
    g = gameStub();
  f.harness.setGame(g.mode);
  await f.voice();
  assert.equal(g.mode.closed, undefined);
  const cb = f.harness.callbacks();
  cb.begin({ first: true, preRollMs: 0 });
  cb.speculate("按空格", { partial: true });
  cb.caption("按空格");
  assert.deepEqual(g.events, []);
  await cb.final("按空格", {});
  await tick();
  assert.equal(g.events[0][0], "command");
  assert.equal(g.events[0][1].key, "space");
  await f.harness.submit("向右划一下");
  assert.equal(g.events.at(-1)[1].type, "swipe");
  assert.equal(f.harness.state().voice, true);
  assert.equal(g.mode.closed, undefined);
  assert(!f.calls.some((e) => Array.isArray(e) && e[0] === "ask"));
});
test("game guests, unknown instructions and preview cannot dispatch inputs", async (t) => {
  const f = desktop(t),
    g = gameStub();
  f.harness.setGame(g.mode);
  await f.harness.submit("按空格", {}, { role: "guest", id: "guest" });
  assert.deepEqual(g.events, []);
  await f.harness.submit("帮我攻击敌人");
  assert.equal(g.events.at(-1)[0], "pause");
  f.harness.setPreview(true);
  await f.harness.submit("按空格");
  assert(g.events.every((e) => e[0] === "pause"));
  assert(!f.calls.some((e) => Array.isArray(e) && e[0] === "ask"));
});
test("voice finals from before a newer game instruction cannot reclaim input", async (t) => {
  const f = desktop(t),
    g = gameStub();
  f.harness.setGame(g.mode);
  await f.voice();
  const cb = f.harness.callbacks();
  cb.begin({ first: true, preRollMs: 0 });
  await f.harness.submit("暂停");
  const count = g.events.length;
  await cb.final("按空格", {});
  await tick();
  assert.equal(g.events.length, count);
});

test("stop narration in game mode preserves the mode, its Escape handler and dictation", async (t) => {
  const f = desktop(t),
    g = gameStub();
  f.harness.setGame(g.mode);
  await f.voice();
  f.harness.setReplies(true);
  const count = f.shortcutEvents.length;
  await f.harness.submit("别念了");
  assert.equal(
    f.shortcutEvents.length,
    count,
    "stopping narration must not unregister game Escape",
  );
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.state().speakReplies, true);
  assert.deepEqual(g.events, []);
  await f.harness.submit("按空格");
  assert.equal(g.events.at(-1)[1].key, "space");
});

test("owner confirmation saves a semantic binding without input; the confirmed name later uses the bounded action path", async (t) => {
  const f = desktop(t),
    g = gameStub();
  const bindings = new Map();
  g.mode.dialogue = {
    bind: (name, value) => bindings.set(name, value),
    lookup: (name) => bindings.get(name),
  };
  g.mode.proposal = { id: 73 };
  g.mode.takeProposal = (id) => {
    assert.equal(id, 73);
    return {
      kind: "binding",
      name: "攻击",
      command: { type: "key", key: "space" },
    };
  };
  g.mode.publish = () => {};
  f.harness.setGame(g.mode);
  await f.harness.submit("确认这个绑定", {}, { id: "guest", role: "guest" });
  assert.equal(bindings.size, 0);
  await f.harness.submit("确认这个绑定");
  assert.deepEqual(g.events, []);
  assert.equal(bindings.get("攻击").key, "space");
  await f.harness.submit("攻击");
  assert.equal(g.events.at(-1)[1].key, "space");
});

test("playing rejects unknown text and voice without consultation, pausing or follow-up speech", async (t) => {
  const f = desktop(t),
    g = gameStub();
  f.harness.setGame(g.mode);
  await f.voice();
  await f.harness.submit("开始游戏");
  assert.equal(g.mode.playing, true);
  g.mode.consult = () => {
    throw Error("model must not be called during play");
  };
  const count = g.events.length,
    epoch = g.mode.epoch;
  await f.harness.submit("帮我释放未配置技能");
  const cb = f.harness.callbacks();
  cb.begin({ first: true, preRollMs: 0 });
  await cb.final("这个游戏攻击是啥键", {});
  await tick();
  assert.equal(g.events.length, count);
  assert.equal(g.mode.epoch, epoch);
  assert(
    !f.calls.some((e) => Array.isArray(e) && ["ask", "speak"].includes(e[0])),
  );
  await f.harness.submit("暂停");
  assert.equal(g.mode.playing, true);
  await f.harness.submit("按空格");
  assert.equal(g.events.at(-1)[1].key, "space");
  await f.harness.submit("暂停并调整规则");
  assert.equal(g.mode.playing, false);
  assert.equal(g.events.at(-1)[0], "edit");
});

test("owner can confirm all pre-game bindings together without dispatching inputs", async (t) => {
  const f = desktop(t),
    g = gameStub();
  const proposal = {
    kind: "profile",
    summary: "confirm together",
    bindings: [
      { name: "攻击", command: { type: "key", key: "q" } },
      { name: "跳跃", command: { type: "key", key: "space" } },
    ],
  };
  g.mode.proposal = { id: 17 };
  g.mode.takeProposal = (id) => {
    assert.equal(id, 17);
    return proposal;
  };
  let applied = 0;
  g.mode.applyProfile = (value) => {
    assert.equal(value, proposal);
    applied++;
  };
  g.mode.snapshot = () => ({ phase: "paused", playing: false });
  f.harness.setGame(g.mode);
  await f.harness.submit("确认这组规则", {}, { role: "guest", id: "guest" });
  assert.equal(applied, 0);
  await f.harness.submit("确认这组规则");
  assert.equal(applied, 1);
  assert.deepEqual(g.events, []);
});

test("owner tree and vector letters go to the display-only stroke player, never to Pilot or guest control", async (t) => {
  const f = desktop(t);
  await f.harness.submit("在屏幕上逐笔画圣诞树");
  await f.harness.submit("写字母 Hello");
  const drawings = f.calls.filter((c) => Array.isArray(c) && c[0] === "ink");
  assert.equal(drawings.length, 2);
  assert.equal(drawings[0][1].kind, "tree");
  assert.equal(drawings[1][1].text, "Hello");
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ask"));
  await f.harness.submit("画圣诞树", {}, { id: "guest", role: "guest" });
  assert.equal(
    f.calls.filter((c) => Array.isArray(c) && c[0] === "ink").length,
    2,
  );
  await f.harness.submit("别念了");
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ink-cancel"));
  await f.harness.submit("停止画画");
  assert.equal(f.calls.at(-1)[1].action, "stop");
});

test("desktop stroke drawing coexists with camera and screen-assist call state without moving it into the video", async (t) => {
  const f = desktop(t);
  const before = JSON.stringify(f.harness.callDrawingState(true));
  await f.harness.submit("画一棵圣诞树");
  await f.harness.submit("在屏幕上写字母 ABC");
  assert.equal(JSON.stringify(f.harness.callDrawingState()), before);
  assert.equal(
    f.calls.filter((c) => Array.isArray(c) && c[0] === "ink").length,
    2,
  );
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ask"));
  assert(!f.ui.some((row) => row[1] === "festive" && row[2]));
  await f.harness.submit("清除画画");
  assert.equal(JSON.stringify(f.harness.callDrawingState()), before);
});
