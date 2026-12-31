const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");
const { setImmediate: tick } = require("node:timers/promises");

function desktop(
  t,
  {
    probability = 0.9,
    locate,
    marker,
    gameSetup = false,
    appleReadiness,
    recognizerReady,
    romanize,
    capture,
    matchingDisplay,
    inkPlan,
    inkRequested = async () => true,
    sameTarget = () => true,
    semanticSnapshot,
    questionReview,
    readTab,
  } = {},
) {
  let quitCount = 0;
  let inkPreparations = 0;
  let recognizerCount = 0;
  const handlers = new Map();
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, handler) => handlers.set(name, handler);
  const calls = [];
  const shortcutEvents = [];
  const ui = [];
  const mainPath = require.resolve("../app/main");
  const mainRequire = createRequire(mainPath);
  const stubs = {
    ...(questionReview && {
      "./turn-review": {
        ...mainRequire("./turn-review"),
        reviewQuestion: questionReview,
      },
    }),
    "./pilot/accounts": { ...mainRequire("./pilot/accounts"), write() {} },
    "./screen-ink-admission": {
      review: async (...args) => ({ requested: await inkRequested(...args) }),
    },
    ...(readTab && {
      "./browser-tabs": {
        ...mainRequire("./browser-tabs"),
        readActiveTab: readTab,
      },
    }),
    ...(inkPlan && {
      "./screen-ink-skill": {
        ...mainRequire("./screen-ink-skill"),
        plan: inkPlan,
        planPrepared: inkPlan,
      },
    }),
    ...(gameSetup && {
      "./game-mode": {
        GameMode: class {
          constructor(options) {
            calls.push(["game-open"]);
            options.state(this.snapshot());
          }
          snapshot() {
            return { phase: "setup", playing: false, canActivate: false };
          }
          close() {
            this.closed = true;
          }
        },
      },
      "./game-overlay-window": {
        GameOverlayWindow: class {
          close() {}
        },
      },
    }),
    ...(locate && { "./locate-object": { locateObject: locate, sameTarget } }),
    ...(capture && { "./pilot/capture": { Capture: capture } }),
    "node:fs": { ...fs, writeFileSync() {} },
    electron: {
      ipcMain,
      app: {
        requestSingleInstanceLock: () => false,
        quit() {
          quitCount++;
        },
        on() {},
        isPackaged: false,
        getPath: () => "/tmp",
        getAppPath: () => "/tmp",
        getVersion: () => "test",
      },
      screen: {
        getDisplayMatching:
          matchingDisplay ||
          (() => ({
            id: 1,
            bounds: { x: 0, y: 0, width: 1000, height: 1000 },
            scaleFactor: 1,
          })),
        getPrimaryDisplay: () => ({
          id: 1,
          bounds: { x: 0, y: 0, width: 1000, height: 1000 },
          scaleFactor: 1,
        }),
        getAllDisplays: () => [],
        getDisplayNearestPoint: () => ({ id: 1 }),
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
      shell: { openExternal: async (url) => calls.push(["external", url]) },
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
        strokes = [];
        prepare() {
          inkPreparations++;
        }
        snapshot() {
          return {
            revision: 0,
            drawing: false,
            pieces: this.strokes.map((s) => ({
              kind: s.artKind,
              complete: true,
            })),
          };
        }
        async applyAndWait(request) {
          this.apply(request);
          return {
            result:
              request.action === "clear"
                ? "cleared"
                : request.action === "stop"
                  ? "stopped"
                  : "drawn",
          };
        }
        apply(request) {
          calls.push(["ink", request]);
          if (request.action === "clear")
            this.strokes = request.kind
              ? this.strokes.filter((s) => s.artKind !== request.kind)
              : [];
          else if (request.action === "art")
            this.strokes.push({ artKind: request.kind });
        }
        cancelPending() {
          if (!this.strokes.length) return false;
          calls.push(["ink-cancel"]);
        }
        clear() {
          calls.push(["ink-clear"]);
          this.strokes = [];
        }
        close() {}
      },
    },
    "./native": {},
    "./linux": { linux: () => ({}) },
    "./controls/platform": {
      platformAccess: () => ({
        close() {},
        run: async (method, options) =>
          method === "snapshot"
            ? semanticSnapshot
              ? semanticSnapshot(options)
              : null
            : [],
      }),
    },
    "./controls/review": {
      approve: async () => true,
      patchMatches: () => true,
      reviewing: () => false,
      reviewCount: () => 0,
    },
    "./silero": {
      Silero: {
        create: async () => ({
          score: async () =>
            typeof probability === "function" ? probability() : probability,
          close() {},
        }),
      },
    },
    "./mac-speech": {
      MacSpeech: class {
        constructor() {
          recognizerCount++;
          this.ready = recognizerReady || Promise.resolve({ onDevice: true });
        }
        begin() {}
        audio() {
          return true;
        }
        end() {}
        cancel() {}
        close() {}
      },
      appleSpeechReadiness:
        appleReadiness ||
        (() => ({
          info: {
            locale: "zh-CN",
            supported: true,
            available: true,
            onDeviceSupported: true,
          },
          error: "",
        })),
      macDictationSettingsUrls:
        mainRequire("./mac-speech").macDictationSettingsUrls,
      macSpeechRomanize: romanize || (() => []),
      macSpeechPinyin: romanize || (() => []),
    },
  };
  const context = vm.createContext({
    require: (id) => (Object.hasOwn(stubs, id) ? stubs[id] : mainRequire(id)),
    process: { platform: "darwin", pid: 100, argv: [], env: {}, on() {} },
    __dirname: path.dirname(mainPath),
    Buffer,
    AbortController,
    AbortSignal,
    DOMException,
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
      setScreenEnabled(value) { config.autoVisionProvider = value ? visionProvider() : ""; },
      localScrollSetup({ visual = false, focus = true, cancelOnFocus = false } = {}, record = () => {}) {
        config.autoVisionProvider = visual ? visionProvider() : "";
        previous = 0;
        let activeReads = 0;
        driver.active = () => {
          if (cancelOnFocus && ++activeReads === 2) epoch++;
          return focus ? 200 : 100;
        };
        driver.typing = () => false;
        driver.scroll = (...args) => record(["native-scroll", ...args]);
        let visible = true;
        bar.hide = () => { visible = false; };
        bar.isVisible = () => visible;
        bar.showInactive = () => { visible = true; };
        visibility = new Visibility(bar);
        config.language = "zh";
        return visualInput();
      },
      scrollDisplay(point, bounds) {
        screen.getCursorScreenPoint = () => point;
        screen.getDisplayNearestPoint = () => ({id: 2, bounds, scaleFactor: 2});
      },
      scrollHistory(record) {
        journal = {
          start() { return this.current = {events: []}; },
          voice() {},
          event(row, event) { row.events.push(event); },
          finish(state) { record(state); },
        };
      },
      setGame(value) { gameMode = value; },
      setPreview(value) { config.dryRun = value; },
      callDrawingState(enable = false, assist = true) {
        if (enable) { callMode = true; cameraOn = true; callAssist = assist; }
        return { callMode, cameraOn, callAssist };
      },
      setEarlyVoice(value) { config.earlyVoice = value; },
      drawSurface(surface, active = true) {
        callMode = active;
        festive = null;
        showFestive("tree", surface);
        clearTimeout(clearFestiveTimer);
        return festive?.surface || (screenInk?.strokes.length ? "screen" : undefined);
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
      expireQuestion() { return questions.expire(); },
      questionGoal(objective) { const intent=harness.intent(objective, {scope:"desktop"}); return harness.beginGoal(objective, {intent, scope:"desktop"}); },
      currentGoal() { return harness.goalCurrent("desktop"); },
      pendingQuestion() { return questions.pending; },
      inkState() { return screenInk?.strokes || []; },
      inkAdmission(scope = "desktop") { return screenInkToken(harness.intent("draw", {scope})); },
      inkPlanEnv(token, text = "在屏幕上画一朵花") { return pilotEnvironment(() => {}).planScreenInk(text, new AbortController().signal, [], token); },
      inkCommit(token, text = "清除屏幕绘画") { return pilotEnvironment(() => {}).screenInk({action:"clear"}, new AbortController().signal, token, text); },
      switchInkSpeaker(role, scope) { live.pilot.env.speaker = {id:role, role}; return harness.intent("new input", {scope}); },
      moveInkDisplay() { displayRevision++; },
      pageSetup(snapshot, translate) {
        captionRoute = () => ({host:"direct", base:"https://example.test", model:"fixture", key:"test"});
        screenCaptureInstance = { display: {id:1, bounds:{x:0,y:0,width:1000,height:1000}, scaleFactor:1}, select(){}, stop(){} };
        pageTranslation.snapshot = snapshot;
        pageTranslation.translatePage = translate;
        pageTranslation.frame = async () => "fixture-image";
      },
      pageStart(command = {}) { return pageTranslateAction(command); },
      pageStop() { return captionAction({action:"stop"}); },
      captionQueue(push) { captionSpeaker = { push, clear(){} }; config.speakReplies = true; },
      pageWorkers() { return harness.work.active.size; },
      screenAnalysis(description, signal) { return analyzeScreen("fixture", description, {signal}); },
      analysisContext(app, display) { activeAppName = () => app; screenCaptureInstance = {display}; },
      foregroundLabels(pid) {
        previous = 200;
        driver.active = () => pid;
        driver.bundlePath = (value) => value === 200 ? "/Applications/Mail.app" : "/Applications/AnyDive.app";
        const env = pilotEnvironment(() => {});
        return { context: env.app(), evidence: env.foregroundApp() };
      },
      browserContext(bundle) { targetBundlePath = () => bundle; },
      warmWeb() { webWarmAt = 0; scheduleWebPrewarm(); },
      cachedWeb() { return currentWebPage(); },
      cacheWeb(url, html) { webDigest.fetchHtml = async () => html; return webDigest.prefetch(url); },
      resetWebContext() { harness.invalidateSource("screen"); },
      inkRoute() { captionRoute = () => ({ host: "direct", base: "https://example.test/v1", model: "fixture", key: "fixture" }); },
      inkAnswer(text) { questions.answer(text); },
      observationSetup(detect) {
        callMode = true; cameraOn = true; callAssist = false; sessionKey = "fixture-only";
        cameraCaptureInstance = { latest: null, clear() {}, setEnabled() {}, fence() {}, stop() {} };
        sceneWatch.detect = detect; sceneWatch.intervalMs = 0;
        let cameraTime = performance.now();
        sceneWatch.clock = () => cameraTime;
        sceneWatch.advanceFrameTime = () => (cameraTime += 180);
      },
      observationState() { return { active: !!sceneWatch.goal, goal: harness.goalCurrent("call:observation:owner") }; },
      observationStart(objective) {
        const intent = harness.intent(objective, {scope: "call:" + callVisualEpoch + ":owner", source: "voice"});
        return controlSceneObservation(
          { action: "start", mode: require("./rps-judge").objective(objective) ? "rps" : "scene", objective },
          intent.controller.signal, sceneObservationToken(intent, speakerDirectory.owner()));
      },
      perceptionSetup(detect) {
        captionRoute = () => ({host:"direct", base:"https://example.test/v1", model:"fixture", key:"fixture"});
        perception.detect = detect; perception.intervalMs = 0; perception.sourceIntervalMs = {};
        let sampleTime = performance.now();
        perception.clock = sceneWatch.clock = () => sampleTime;
        sceneWatch.advanceFrameTime = () => (sampleTime += 180);
        sceneWatch.intervalMs = 0;
        sceneWatch.detect = async (route, frame, objective, signal, options) => ({
          phase:"waiting", key:"", message:"",
          observation: {...await detect(route, frame, options.context.perception), facts:[]},
        });
      },
      perceptionFrame(source, sequence) {
        const frame = {sequence, at:sceneWatch.advanceFrameTime(), url:"fixture-" + source + sequence};
        const accepted = perception.offer(source, frame);
        if (source === "camera") { ensureResidentScene(); void sceneWatch.offer(frame, captionRoute()); }
        return accepted;
      },
      perceptionRecords(sources) { return perception.read(sources); },
      residentStartup() {
        config.onboarded = true;
        bar.show = () => {}; bar.focus = () => {};
        show();
        return { running: screenSemantic?.running, voice };
      },
      observationFlush() { return sceneWatch.flush(); },
      residentCameraFrame(sequence) {
        cameraCaptureInstance.latest = { sequence, at: sceneWatch.advanceFrameTime(), url: "data:image/jpeg;base64,AA==" };
        offerSceneFrame();
      },
      async observationFrame(sequence) {
        const frame = { sequence, at: sceneWatch.advanceFrameTime(), url:"data:image/jpeg;base64,AA==" };
        cameraCaptureInstance.latest = frame;
        return sceneWatch.offer(frame, captionRoute());
      },
      locationSetup(assist = false) {
        callMode = true; cameraOn = true; callAssist = assist; sessionKey = "fixture-only";
        cameraCaptureInstance = { fence() {}, setEnabled() {}, clear() {}, stop() {}, display: {bounds:{width:640,height:480}}, frame: async () => ({ images:["data:image/jpeg;base64,AA=="], meta:{frameTime:1} }) };
      },
      localMarkerSetup() {
        callMode = false; cameraOn = false; callAssist = false; sessionKey = "fixture-only";
      },
      markerConversation() {
        return conversationFor(apiKey()).context("", null, {scope:"desktop", speaker:speakerDirectory.owner()});
      },
      async modelMarker(request, text) {
        // Simulate an explicit semantic model tool call, not a regex router.
        // The separate Pilot tests exercise parsing and tool admission.
        const env = pilotEnvironment(() => {});
        const intent = harness.current;
        const token = env.locationHintToken(intent, live.pilot.env.speaker);
        const result = await env.locateHint(request, intent.controller.signal, token, text);
        if (result) finish(result.message);
      },
      clearHint() { clearLocationHint(); },
      inputLease(signal) { return harness.input.acquire({signal, source:"pilot"}); },
      pointerMoves(record) { driver.move = (point) => record(point); },
      preselect(point, signal) { return pilotEnvironment(() => {}).preSelect(point, signal); },
      installMarks(record) {
        overlay = { isDestroyed:()=>false, isVisible:()=>true, getBounds:()=>({x:0,y:0,width:1000,height:1000}), setBounds(bounds){record(["mark-bounds",bounds]);}, showInactive(){}, hide(){record(["mark-hidden"]);}, webContents:{send:(...v)=>record(["mark-ipc",...v])} };
      },
      markBox() { mark({action:"box",x:100,y:100,w:100,h:100}); },
      delayPreviewVoices(promise) { narrator.availableVoices = () => promise; },
      stubSystemVoices(say, voices) {
        narrator.availableVoices = async () => voices || [{ name: "Tingting", locale: "zh-CN" }, { name: "Samantha", locale: "en-US" }];
        narrator.say = async (text, rate, options) => say({ text, rate, options });
      },
      setBleed(value) {
        bleed.measure = () => ({ bleed: value, score: value ? 1 : 0, playing: value });
        systemAudio = value ? { running: true, now: () => 0 } : null;
      },
      setMedia(value) {
        bleed.measure = () => value;
        systemAudio = { running: true, now: () => 1000 };
      },
      mediaDuckProbe(record, productionAudible = false) {
        driver.press = () => { throw Error("Mac duck must not send blind media keys"); };
        const lease = { values: [{before:0.6, applied:0.03}] };
        duck.volume = {
          lower(target) { record("lower:" + target); return lease; },
          restore(value) { if (value !== lease) throw Error("wrong volume lease"); record("restore"); return true; },
        };
        if (!productionAudible) duck.audible = () => true;
        return () => duck.restore();
      },
      setSpeaking(value) {
        speechTurn.current = value ? {} : null;
        speechTurn.reply = value ? "好的，这是测试回答。" : "";
      },
      play(audio) { return playback.play(audio, new AbortController().signal); },
      playbackState: () => ({ ducked: playback.ducked, id: playback.pending?.id }),
      playbackReceipt(value) { playback.receive(value); },
      micAllowed(owner) { return micDecision("停止", owner, "interrupt"); },
      setOwner(value, final = value) {
        ownerGateInstance = {
          threshold: 0.34,
          clear() {}, discardLiveAudio() {}, beginUtterance() {}, resumeUtterance() {}, endUtterance() {}, start() {}, setSampleRate() {}, push() {},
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
      beginWork(sources, { scope = "desktop", kind = "planner" } = {}) {
        harness.beginGoal("test live goal", { scope });
        const controller = new AbortController();
        controller.work = harness.beginWork({ kind, token: harness.goalToken(scope), sources, signal: controller.signal });
        controller.work.signal.addEventListener("abort", () => controller.abort(controller.work.signal.reason), { once: true });
        live.pilot.run = controller;
        return controller;
      },
      goalState: () => harness.goalCurrent(),
      changeCall: (next) => setCall(next),
      callSnapshot: () => ({ ...callState(), revision: displayRevision }),
      configureCallContext({ assist = false, camera = false } = {}, onSemantic = () => {}) {
        callMode = true; callAssist = assist; cameraOn = camera;
        voice = true;
        live.pilot.listening = true;
        screenSemantic = { stop: () => onSemantic("stop"), start: () => onSemantic("start"), resume() {} };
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
      pipSetup(factory) { cameraPip.createWindow=factory; cameraPip.workArea=()=>({x:-1000,y:0,width:1000,height:800}); return cameraPip; },
      callbacks: () => dictation?.cb,
      dictation: () => dictation,
      state: () => ({ busy, voice, epoch, live: !!live, speakReplies: config.speakReplies }),
      taskSnapshot: () => suspended,
      submit,
      seedTranscript(text) { voiceTurnGate.accept(text); },
      recordDiagnostics(rows) { diagnostics = { enabled: true, record: (event, values) => rows.push({event, ...values}) }; },
      setReplies(enabled) { setSpeakReplies(enabled, "stop-button"); },
      setOthers(value) { allowOthers = value; },
      semanticActive: () => screenSemanticReader().active(),
      setRealtime(value) { config.deepseekRealtime = value; },
      close() { cameraPip.close(); perception.reset(); perceptionInputs.clear(); effectRecovery?.cancel(); pageTranslation.cancel(); webWarmWork?.cancel(); clearTimeout(webWarmTimer); dictation?.close(); sceneWatch.stop(); screenSemantic?.stop(); clearIdleTaskTimer(); },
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
      invalidateVisualContext({ cancelRun = true } = {}) {
        calls.push("visual-invalidated");
        if (cancelRun) this.run?.abort();
      },
      clearSpeechFrame() {},
      candidate() {},
    },
    interrupt() {
      calls.push("interrupt");
    },
    ask(text) {
      calls.push(["ask", text]);
      return marker ? harness.modelMarker(marker, text) : Promise.resolve();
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
      getBounds: () => ({ x: 0, y: 0, width: 480, height: 600 }),
      showInactive() {},
      webContents: {
        send: (...args) => {
          ui.push(args);
          if (args[0] === "ui" && args[1] === "locationHint" && args[2])
            ipcMain.emit("locationHintReceipt", harness.sender(), {
              markerId: args[2].markerId,
              revision: args[2].revision,
              state: "rendered",
            });
        },
      },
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
  t.after(() => harness.close());
  return {
    quitCount: () => quitCount,
    inkPreparations: () => inkPreparations,
    recognizerCount: () => recognizerCount,
    handlers,
    ipcMain,
    calls,
    shortcutEvents,
    ui,
    fake,
    harness,
    async voice() {
      t.after(() => harness.close());
      const result = await handlers.get("voice")(harness.sender(), false);
      return result;
    },
    async audio() {
      ipcMain.emit("audio", null, Buffer.alloc(960));
      await harness.dictation().serial;
    },
  };
}

test("Mac settings retain the live task checkpoint across a backend change, but Stop discards it", (t) => {
  const f = desktop(t);
  const saved = {
    pending: true,
    goal: "collect links, then send them to the confirmed chat",
    goalToken: { scope: "desktop", goalId: 1, revision: 1 },
    progress: 4,
    log: [{ commands: "open browser", completed: 1 }],
    taskMemory: { outputJournal: [{ state: "completed", kind: "text" }] },
    conversation: {
      previousTurns: [
        {
          id: 1,
          goal: { scope: "desktop", goalId: 1 },
          request: "collect links",
        },
        {
          id: 2,
          goal: { scope: "desktop", goalId: 99 },
          request: "unrelated private topic",
        },
      ],
      olderExcerpts: [{ quote: "unrelated old memory" }],
    },
  };
  f.fake.pilot.suspendedTask = (includeConversation) => {
    assert.equal(includeConversation, true);
    return structuredClone(saved);
  };
  f.ipcMain.emit("stop", f.harness.sender(), "settings");
  assert.equal(f.harness.taskSnapshot()?.progress, 4);
  assert.equal(f.harness.state().live, false);
  assert(
    !f.ui.some((row) => row[1] === "resumable"),
    "retaining Mac progress must not enable the Windows Run/Entire desktop UI",
  );

  // Saving happens after opening Settings already closed the old client.
  f.handlers.get("save")(f.harness.sender(), {
    provider: "deepseek",
    pilotVision: { host: "qwen", model: "qwen3-vl-flash" },
    model: "deepseek-flash",
    pilotKey: "fixture-not-a-secret",
    rememberVision: false,
    preferences: "",
    gatewayLine: "cdn",
  });
  const next = f.harness.taskSnapshot();
  assert.equal(next?.progress, 4);
  assert.deepEqual(next.taskMemory, saved.taskMemory);
  assert.deepEqual(next.log, saved.log);
  assert.deepEqual(
    Array.from(next.conversation.previousTurns, (r) => r.id),
    [1],
  );
  assert.equal(next.conversation.olderExcerpts.length, 0);
  f.ipcMain.emit("stop", f.harness.sender());
  assert.equal(f.harness.taskSnapshot(), null);
});

test("removing the backend key discards a retained Mac task", (t) => {
  const f = desktop(t);
  f.fake.pilot.suspendedTask = () => ({ pending: true, progress: 4 });
  f.ipcMain.emit("stop", f.harness.sender(), "settings");
  f.handlers.get("save")(f.harness.sender(), {
    provider: "deepseek",
    pilotVision: { host: "direct", model: "deepseek-flash" },
    model: "deepseek-flash",
    remove: true,
    preferences: "",
    gatewayLine: "cdn",
  });
  assert.equal(f.harness.taskSnapshot(), null);
});

test("Mac settings IPC saves timeout preferences and rejects invalid edits without changing the active values", (t) => {
  const f = desktop(t);
  f.fake.pilot.suspendedTask = () => null;
  f.ipcMain.emit("stop", f.harness.sender(), "settings");
  const prefs = {
    provider: "deepseek",
    pilotVision: { host: "qwen", model: "qwen3-vl-flash" },
    model: "deepseek-flash",
    pilotKey: "fixture-not-a-secret",
    rememberVision: false,
    preferences: "",
    gatewayLine: "cdn",
  };
  const values = { requestSeconds: 120, visualSeconds: 8 };
  const saved = f.handlers.get("save")(f.harness.sender(), {
    ...prefs,
    modelTimeouts: values,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(saved.modelTimeouts)), values);
  assert.equal(require("../app/model-timeouts").visualMs(4500), 8000);
  assert.throws(() =>
    f.handlers.get("save")(f.harness.sender(), {
      ...prefs,
      modelTimeouts: { ...values, visualSeconds: 0.5 },
    }),
  );
  const retained = f.handlers.get("save")(f.harness.sender(), prefs);
  assert.deepEqual(JSON.parse(JSON.stringify(retained.modelTimeouts)), values);
  const restored = f.handlers.get("save")(f.harness.sender(), {
    ...prefs,
    modelTimeouts: { requestSeconds: 90, visualSeconds: 0 },
  });
  assert.equal(restored.modelTimeouts.visualSeconds, 0);
  assert.equal(require("../app/model-timeouts").visualMs(4500), 4500);
});

test("closing ASR preserves a live goal, queued question, TTS and camera observation", async (t) => {
  const f = desktop(t);
  await f.voice();
  const callbacks = f.harness.callbacks();
  f.harness.configureCallContext({ assist: false, camera: true });
  const controller = new AbortController();
  f.fake.pilot.run = controller;
  f.harness.setBusy(true);
  f.harness.setReplies(true);
  f.harness.setSpeaking(true);
  const question = f.harness
    .question({ question: "选哪一个？", options: ["A", "B"] })
    .catch(() => {});
  t.after(() => f.harness.cancelQuestion());
  const before = f.harness.state();
  const call = f.harness.callSnapshot();
  const old = f.harness.dictation();
  await f.handlers.get("voiceStop")(f.harness.sender());
  assert.equal(old.closed, true);
  assert.equal(f.harness.state().voice, false);
  assert.equal(f.harness.state().epoch, before.epoch);
  assert.equal(f.harness.state().busy, true);
  assert.equal(f.harness.state().live, true);
  assert.equal(f.harness.speaking(), true);
  assert.equal(controller.signal.aborted, false);
  assert(f.harness.pendingQuestion());
  assert.equal(
    JSON.stringify(f.harness.callSnapshot()),
    JSON.stringify({ ...call, voice: false }),
  );
  await callbacks.final("迟到的旧指令", {});
  assert(
    !f.calls.some(
      (value) => Array.isArray(value) && value[1] === "迟到的旧指令",
    ),
  );
  f.harness.cancelQuestion();
  await question;
});

test("text input and TTS work without ASR configuration, and muted output stays text-only", async (t) => {
  const f = desktop(t);
  t.after(() => f.harness.close());
  f.harness.setRealtime(false);
  const heard = [];
  f.harness.replySpeech(
    (text) => heard.push(text),
    (text) => heard.push(text),
  );
  assert.equal(
    await f.handlers.get("replyAudio")(f.harness.sender(), false),
    false,
  );
  f.harness.pushReply("不应该念出。");
  f.harness.readReply("仍然是文字。");
  assert.deepEqual(heard, []);
  assert.equal(f.harness.state().voice, false);
  assert.equal(f.harness.dictation(), undefined);
  assert.equal(
    await f.handlers.get("replyAudio")(f.harness.sender(), true),
    true,
  );
  f.harness.newReply();
  assert.equal(f.harness.pushReply("纯文字输入得到的语音回复。"), true);
  f.harness.finishReply("纯文字输入得到的语音回复。");
  await tick();
  assert(heard.includes("纯文字输入得到的语音回复。"));
  assert.equal(f.harness.state().voice, false);
});

test("opening a video call leaves TTS preference off and preserves text-only interaction", async (t) => {
  const f = desktop(t);
  t.after(() => f.harness.close());
  await f.harness.changeCall({ active: true, camera: true });
  assert.equal(f.harness.callSnapshot().active, true);
  assert.equal(f.harness.callSnapshot().camera, true);
  assert.equal(f.harness.state().voice, false);
  assert.equal(f.harness.state().speakReplies, false);
  assert(!f.ui.some((value) => value[1] === "speakReplies" && value[2]));
});

test("a busy screen task can add a call without revoking its input source or restarting ASR/TTS", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.setScreenEnabled(true);
  f.harness.setReplies(true);
  f.harness.setSpeaking(true);
  const session = f.harness.dictation();
  const run = f.harness.beginWork(["screen", "control"]);
  f.harness.setBusy(true);
  const before = f.harness.state();
  const revision = f.harness.callSnapshot().revision;
  const goalId = f.harness.goalState().id;
  await f.handlers.get("call")(f.harness.sender(), {
    active: true,
    camera: true,
  });
  const call = f.harness.callSnapshot();
  assert.equal(call.active, true);
  assert.equal(call.camera, true);
  assert.equal(call.assist, true);
  assert.equal(call.revision, revision, "desktop coordinates/source unchanged");
  assert.equal(run.signal.aborted, false);
  assert.equal(f.harness.goalState().id, goalId);
  assert.equal(f.harness.dictation(), session);
  assert.equal(f.harness.state().epoch, before.epoch);
  assert.equal(f.harness.state().busy, true);
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.state().speakReplies, true);
  assert.equal(f.harness.speaking(), true);
  assert(!f.calls.includes("interrupt"));
  run.work.close();
});

test("call entry inherits screen opt-out and explicit assist override still fences the old worker", async (t) => {
  const f = desktop(t);
  f.harness.setScreenEnabled(false);
  await f.harness.changeCall({ active: true, camera: true });
  assert.equal(f.harness.callSnapshot().assist, false);
  assert.equal(f.harness.state().voice, false);
  await f.harness.changeCall({ active: false });
  f.harness.setScreenEnabled(true);
  const run = f.harness.beginWork(["screen", "control"]);
  f.harness.setBusy(true);
  await f.harness.changeCall({ active: true, camera: true, assist: false });
  assert.equal(f.harness.callSnapshot().assist, false);
  assert.equal(run.signal.aborted, true);
  run.work.close();
});

test("an utterance crossing desktop-to-call is fenced, but the same hot recognizer accepts the next turn", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.setOwner({
    known: true,
    owner: true,
    score: 0.8,
    reason: "matched",
  });
  const session = f.harness.dictation();
  await f.audio();
  await f.audio();
  assert(session.pending);
  const generation = session.generation;
  await f.harness.changeCall({ active: true, camera: true });
  assert.equal(f.harness.dictation(), session);
  assert.equal(session.closed, undefined);
  assert.equal(session.generation, generation + 1);
  assert.equal(session.pending, false);
  await f.harness.callbacks().final("旧画面的指令", {});
  assert(!f.calls.some((x) => Array.isArray(x) && x[1] === "旧画面的指令"));
  // Continuous audio must also recover from bounded suppression, without
  // needing to switch the user's voice-input preference off and on.
  for (let i = 0; i < 66; i++) await f.audio();
  assert(session.pending);
  await f.harness.callbacks().final("你好吗", {});
  await tick();
  assert(
    f.calls.some(
      (x) => Array.isArray(x) && x[0] === "ask" && x[1] === "你好吗",
    ),
  );
  assert.equal(f.harness.state().voice, true);
});

test("call-entry short speech rejection is visible and cannot gain control or stop the ASR session", async (t) => {
  const f = desktop(t);
  await f.voice();
  const session = f.harness.dictation();
  await f.harness.changeCall({
    active: true,
    camera: true,
    assist: false,
    others: false,
  });
  f.harness.setOwner({
    known: true,
    owner: false,
    reason: "mismatch",
    score: 0.266,
    seconds: 0.6,
  });
  const cb = f.harness.callbacks();
  cb.begin({ first: true });
  await cb.final("你好", {});
  assert(
    f.ui.some(
      (x) => x[1] === "caption" && /owner voice|主人声纹/.test(x[2]?.text),
    ),
  );
  assert(!f.calls.some((x) => Array.isArray(x) && x[0] === "ask"));
  assert.equal(f.harness.dictation(), session);
  assert.equal(f.harness.state().voice, true);
  f.harness.setOwner({
    known: true,
    owner: true,
    reason: "matched",
    score: 0.404,
  });
  cb.begin({ first: true });
  await cb.final("你好吗", {});
  assert(
    f.calls.some(
      (x) => Array.isArray(x) && x[0] === "ask" && x[1] === "你好吗",
    ),
  );
});

test("call entry resolves inherited screen preference after camera permission, not before", async (t) => {
  const f = desktop(t),
    permission = Promise.withResolvers();
  f.harness.setScreenEnabled(true);
  f.harness.cameraPermission(permission.promise);
  const entering = f.harness.changeCall({ active: true, camera: true });
  await tick();
  f.harness.setScreenEnabled(false);
  permission.resolve(true);
  await entering;
  assert.equal(f.harness.callSnapshot().active, true);
  assert.equal(f.harness.callSnapshot().assist, false);
});

test("empty ASR receipts restore temporary duck state without cancelling a task or muting future replies", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.setReplies(true);
  f.harness.setSpeaking(true);
  f.harness.setBusy(true);
  const cb = f.harness.callbacks(),
    session = f.harness.dictation();
  const records = [];
  f.harness.recordDiagnostics(records);
  cb.begin({ first: true });
  cb.segment({
    state: "skipped",
    reason: "no-transcript",
    hasCaption: false,
    previousChars: 6,
    captionChars: 0,
    details: [{ domain: "kAFAssistantErrorDomain", code: 1110 }],
  });
  cb.empty({ segments: 1, totalMs: 530 });
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.state().busy, true);
  assert.equal(f.harness.speaking(), true);
  assert.equal(f.harness.state().speakReplies, true);
  assert.equal(f.harness.dictation(), session);
  assert(
    records.some(
      (r) => r.event === "voice-segment" && r.reason === "no-transcript",
    ),
  );
  assert(!f.calls.includes("interrupt"));
});

test("late microphone permission cannot reopen ASR after its input port is disabled", async (t) => {
  const f = desktop(t);
  const permission = Promise.withResolvers();
  f.harness.cameraPermission(permission.promise);
  const pending = f.voice();
  await tick();
  await f.handlers.get("voiceStop")(f.harness.sender());
  permission.resolve(true);
  assert.equal(await pending, undefined);
  assert.equal(f.harness.state().voice, false);
  assert.equal(f.harness.dictation(), null);
});

test("desktop perception admission depends on its own opt-in, not microphone or TTS state", async (t) => {
  const f = desktop(t);
  t.after(() => f.harness.close());
  assert.equal(f.harness.state().voice, false);
  f.harness.setReplies(false);
  assert.equal(f.harness.semanticActive(), true);
  await f.harness.changeCall({ active: true, camera: true, assist: false });
  assert.equal(f.harness.semanticActive(), false);
  await f.harness.changeCall({ assist: true });
  assert.equal(f.harness.semanticActive(), true);
  assert.equal(f.harness.state().voice, false);
});

test("starting voice prewarms ink without drawing or submitting a command", async (t) => {
  const f = desktop(t);
  await f.voice();
  assert.equal(f.inkPreparations(), 1);
  assert.equal(f.harness.inkState().length, 0);
  assert(
    !f.calls.some((c) => Array.isArray(c) && ["ink", "ask"].includes(c[0])),
  );
  assert.equal(f.harness.state().voice, true);
  await f.voice();
  assert.equal(f.inkPreparations(), 1);
  assert.equal(f.harness.state().voice, true);
});

test("general drawing uses the configured semantic skill and clarifies before committing", async (t) => {
  const calls = [];
  const f = desktop(t, {
    inkPlan: async (route, input, state, options) => {
      calls.push({ route, input, state, exchanges: [...options.exchanges] });
      if (!options.exchanges.length)
        return { question: { question: "是写在屏幕上吗？", options: [] } };
      return { drawing: { action: "art", kind: "letters", text: "前程似锦" } };
    },
  });
  t.after(() => f.harness.close());
  f.harness.inkRoute();
  const pending = f.harness.submit("帮我写一个祝福语");
  await tick();
  assert(f.harness.pendingQuestion());
  assert.equal(f.harness.inkState().length, 0);
  f.harness.inkAnswer("在屏幕上写前程似锦");
  await pending;
  assert.equal(calls.length, 2);
  assert.equal(calls[1].exchanges[0].answer, "在屏幕上写前程似锦");
  assert.equal(f.harness.inkState().length, 1);
  assert.equal(f.harness.state().busy, false);
});

test("semantic drawing adapter warms only the renderer and rejects a stale display before planning", async (t) => {
  const prepared = Promise.resolve({});
  let plans = 0;
  const f = desktop(t, {
    inkPlan: async () => {
      plans++;
      return { drawing: { action: "art", kind: "flower" }, prepared };
    },
  });
  t.after(() => f.harness.close());
  f.harness.inkRoute();
  const token = f.harness.inkAdmission();
  const result = await f.harness.inkPlanEnv(token);
  assert.equal(result.prepared, prepared);
  assert.equal(plans, 1);
  assert.equal(f.inkPreparations(), 1);
  assert.equal(f.harness.inkState().length, 0);
  f.harness.moveInkDisplay();
  assert.throws(() => f.harness.inkPlanEnv(token), { name: "AbortError" });
  assert.equal(plans, 1);
  assert.equal(f.inkPreparations(), 1);
});

test("a newer local clear fences a late semantic drawing and releases the busy state", async (t) => {
  const late = Promise.withResolvers();
  let signal;
  const f = desktop(t, {
    inkPlan: async (_r, _t, _s, options) => {
      signal = options.signal;
      return late.promise;
    },
  });
  t.after(() => f.harness.close());
  f.harness.inkRoute();
  const pending = f.harness.submit("在屏幕上画一匹马");
  await tick();
  assert.equal(f.harness.state().busy, true);
  await f.harness.submit("清除屏幕上的标注");
  assert.equal(signal.aborted, true);
  late.resolve({ drawing: { action: "art", kind: "letters", text: "late" } });
  await pending;
  assert.equal(f.harness.inkState().length, 0);
  assert.equal(f.harness.state().busy, false);
});

test("ordinary conversation does not implicitly erase an accepted unfinished drawing", async (t) => {
  const f = desktop(t);
  t.after(() => f.harness.close());
  await f.harness.submit("写 Merry Christmas");
  await f.harness.submit("今天有什么好消息");
  assert.equal(f.harness.inkState().length, 1);
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ink-cancel"));
});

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
  const history = new (require("../app/input-history").History)();
  for (const [, name, data] of f.ui)
    if (name === "caption") history.caption(data);
  assert.deepEqual(history.rows, ["打开微信然后找张三"]);
  cb.recovered({ segments: 1 });
  for (const [, name, data] of f.ui)
    if (name === "caption") history.caption(data);
  assert.deepEqual(history.rows, ["打开微信然后找张三"]);
});

test("main submits the whole spoken instruction once across two natural clause pauses", async (t) => {
  let now = performance.now();
  t.mock.method(performance, "now", () => now);
  const f = desktop(t);
  await f.voice();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  const speculations = [];
  f.fake.pilot.speculate = (text) => speculations.push(text);
  const adapter = f.harness.dictation();
  const feed = (frames, probability) => {
    for (let i = 0; i < frames; i++) {
      now += 32;
      adapter.process(Buffer.alloc(960), probability);
    }
  };
  const clauses = [
    "在新闻网站找两条光刻机新闻",
    "然后把完整链接和摘要发到目标聊天群",
    "发完以后再发一个表情",
  ];
  for (const [index, clause] of clauses.entries()) {
    feed(4, 0.9);
    feed(8, 0);
    adapter.speech.onEvent({
      type: "final",
      id: adapter.parts.at(-1).id,
      text: clause,
    });
    feed([10, 20, 24][index], 0);
    adapter.flush();
    await tick();
    if (index < 2) {
      assert(!f.calls.includes("interrupt"));
      assert(
        !f.calls.some((row) => Array.isArray(row) && row[0] === "ask"),
        "no task may start from an unfinished spoken instruction",
      );
    }
  }
  assert(
    speculations.length > 0,
    "read-only preparation can overlap the pause",
  );
  assert.deepEqual(
    f.calls.filter((row) => Array.isArray(row) && row[0] === "ask"),
    [["ask", clauses.join(" ")]],
  );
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

test("Apple readiness and Dictation settings remain usable during a busy live call", async (t) => {
  const checked = [];
  const f = desktop(t, {
    appleReadiness: (...args) => {
      checked.push(args);
      return {
        info: {
          locale: "zh-CN",
          supported: true,
          available: true,
          onDeviceSupported: false,
        },
        error: "",
      };
    },
  });
  await f.voice();
  f.harness.callDrawingState(true);
  f.harness.setBusy(true);
  f.harness.setSpeaking(true);
  const recognizer = f.harness.dictation();
  const before = f.harness.state();
  f.calls.length = 0;
  const records = [];
  f.harness.recordDiagnostics(records);
  assert.equal(
    await f.handlers.get("checkPilotVoice")(f.harness.sender(), {
      host: "apple",
      model: "zh-CN",
      online: true,
    }),
    "zh-CN",
  );
  assert.deepEqual(checked, [["zh-CN", true]]);
  assert.equal(
    await f.handlers.get("openDictationSettings")(f.harness.sender()),
    true,
  );
  assert.equal(
    f.calls.filter((v) => Array.isArray(v) && v[0] === "external").length,
    1,
  );
  assert.equal(f.harness.dictation(), recognizer);
  assert.deepEqual(f.harness.state(), before);
  assert.equal(f.harness.speaking(), true);
  assert(!f.calls.includes("interrupt"));
  assert(
    records.some(
      (r) =>
        r.event === "voice-check" &&
        r.state === "ready" &&
        r.voiceEnabled &&
        r.dictationActive &&
        r.busy &&
        r.call &&
        r.online &&
        !r.onDevice,
    ),
  );
  await assert.rejects(
    f.handlers.get("checkPilotVoice")({}, { host: "apple", model: "zh-CN" }),
    /Unavailable/,
  );
  await assert.rejects(
    f.handlers.get("openDictationSettings")({}),
    /Unavailable/,
  );
  assert.equal(
    checked.length,
    1,
    "unauthorized sender cannot probe the engine",
  );
});

test("a real Apple asset failure stays actionable and is diagnosed without credentials", async (t) => {
  const f = desktop(t, {
    appleReadiness: () => ({
      info: {
        locale: "zh-CN",
        supported: true,
        available: true,
        onDeviceSupported: false,
      },
      error:
        "On-device recognition is unavailable for this language or Mac. Enable Dictation and download its language in System Settings, or allow Apple online recognition in AnyDive Settings.",
    }),
  });
  await f.voice();
  const records = [];
  f.harness.recordDiagnostics(records);
  await assert.rejects(
    f.handlers.get("checkPilotVoice")(f.harness.sender(), {
      host: "apple",
      model: "zh-CN",
      online: false,
      key: "PRIVATE_KEY",
      base: "PRIVATE_URL",
    }),
    /On-device recognition/,
  );
  assert(
    records.some(
      (r) =>
        r.event === "voice-check" &&
        r.state === "unavailable" &&
        !r.onDevice &&
        !r.online,
    ),
  );
  assert(
    records.some(
      (r) =>
        r.event === "error" &&
        r.stage === "voice-check" &&
        r.state === "failed",
    ),
  );
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE/);
  assert.equal(f.harness.state().voice, true);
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

test("legacy runs keep a conservative invalidation boundary while no-op calls do nothing", async (t) => {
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

test("control mode changes fence old ASR finals but preserve independent completed narration", async (t) => {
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
    true,
    "completed playback is independent from the next visual request",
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
    assert(
      f.ui.some(
        ([, name, data]) =>
          name === "caption" &&
          data?.text === "别说了" &&
          data.final === true &&
          data.source === "microphone",
      ),
    );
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
test("the production microphone VAD ducks mixed playback despite sparse scores, before any transcript or identity", async (t) => {
  const scores = [undefined, 0.9, undefined, 0.9, 0.9];
  const f = desktop(t, { probability: () => scores.shift() });
  await f.voice();
  const writes = [],
    records = [];
  const restore = f.harness.mediaDuckProbe((value) => writes.push(value), true);
  t.after(restore);
  f.harness.recordDiagnostics(records);
  f.harness.setMedia({
    playing: true,
    nearEnd: true,
    bleed: false,
    score: 0.1,
    mic: 0.08,
    system: 0.3,
    referenceAgeMs: 20,
    micAgeMs: 0,
  });
  f.harness.setOwner({ known: false, owner: true, reason: "short", score: 0 });
  for (let i = 0; i < 5; i++) {
    f.harness.dictation().audio(Buffer.alloc(960));
    await f.harness.dictation().serial;
  }
  assert.deepEqual(writes, ["lower:0.03"]);
  const started = records.find(
    (r) => r.event === "duck" && r.state === "started",
  );
  assert.equal(started.reason, "near-end-probe");
  assert.equal(started.media.nearEnd, true);
  assert(!records.some((r) => r.event === "voice-final"));
  assert.equal(
    f.harness.micAllowed({ known: false, reason: "short" }).accept,
    false,
  );
  f.harness.callbacks().empty({ segments: 1, totalMs: 50 });
  f.harness.callbacks().status("No clear transcript. Please repeat.");
  assert.deepEqual(
    writes,
    ["lower:0.03"],
    "early ASR empties cannot undo the acoustic lease",
  );
  restore();
  assert.deepEqual(writes, ["lower:0.03", "restore"]);
});

test("media duck resumes after owner identity warms on partials, not only at UNKNOWN onset", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks(),
    keys = [];
  const restore = f.harness.mediaDuckProbe((key) => keys.push(key));
  f.harness.setOwner({ known: false, owner: true, reason: "short", score: 0 });
  cb.begin({ first: true });
  cb.caption("请帮我");
  await tick();
  assert.deepEqual(keys, []);
  f.harness.setOwner({
    known: true,
    owner: false,
    reason: "guest",
    speakerId: "guest-a",
    score: 0.2,
  });
  cb.caption("请帮我打开");
  await tick();
  assert.deepEqual(
    keys,
    [],
    "guest cannot duck through the owner command lane",
  );
  f.harness.setOwner({
    known: true,
    owner: true,
    reason: "matched",
    score: 0.5,
  });
  cb.caption("请帮我打开新闻");
  await tick();
  assert.deepEqual(keys, ["lower:0.03"]);
  restore();
  assert.deepEqual(keys, ["lower:0.03", "restore"]);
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
test("compound tree and lettering stay on the local owner route in a camera call", async (t) => {
  const f = desktop(t);
  f.harness.callDrawingState(true, false);
  const input = "嗨and在屏幕上画一个圣诞树然后写上Merry Christmas";
  await f.harness.submit(input, {}, { id: "owner", role: "owner" });
  const drawings = f.calls.filter((c) => Array.isArray(c) && c[0] === "ink");
  assert.equal(drawings.length, 1);
  assert.equal(drawings[0][1].action, "batch");
  assert.equal(drawings[0][1].requests[1].text, "Merry Christmas");
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ask"));
  await f.harness.submit(input, {}, { id: "guest", role: "guest" });
  assert.equal(
    f.calls.filter((c) => Array.isArray(c) && c[0] === "ink").length,
    1,
  );
});

test("only the bar's main frame can request the normal application quit lifecycle", (t) => {
  const f = desktop(t);
  const before = f.quitCount();
  f.ipcMain.emit("quit", { sender: {}, senderFrame: {} });
  f.ipcMain.emit("quit", { ...f.harness.sender(), senderFrame: {} });
  assert.equal(f.quitCount(), before);
  f.ipcMain.emit("quit", f.harness.sender());
  assert.equal(f.quitCount(), before + 1);
});
test("a voiceprint mismatch explains owner-only drawing without a misleading model reply or implicit promotion", async (t) => {
  const f = desktop(t);
  await f.voice();
  const before = JSON.stringify(f.harness.callDrawingState(true, false));
  f.harness.setOthers(true);
  f.harness.setOwner({
    known: true,
    owner: false,
    score: 0.231,
    reason: "mismatch",
  });
  await f.harness.callbacks().final("屏幕上画个圣诞树", {});
  await tick();
  assert(
    !f.calls.some((c) => Array.isArray(c) && ["ink", "ask"].includes(c[0])),
  );
  assert(
    f.ui.some(
      (r) => r[1] === "status" && /not verified as the owner/.test(r[2]),
    ),
  );
  assert.equal(JSON.stringify(f.harness.callDrawingState()), before);
  await f.harness.submit("屏幕上画个圣诞树");
  assert.equal(
    f.calls.filter((c) => Array.isArray(c) && c[0] === "ink").length,
    1,
  );
  assert.equal(JSON.stringify(f.harness.callDrawingState()), before);
});
test("verified owner draws in a pure camera conversation without enabling screen assist", async (t) => {
  const f = desktop(t);
  await f.voice();
  const before = JSON.stringify(f.harness.callDrawingState(true, false));
  f.harness.setOwner({
    known: true,
    owner: true,
    score: 0.437,
    reason: "matched",
  });
  await f.harness.callbacks().final("屏幕上画个圣诞树", {});
  await tick();
  assert.equal(
    f.calls.filter((c) => Array.isArray(c) && c[0] === "ink").length,
    1,
  );
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ask"));
  assert.equal(JSON.stringify(f.harness.callDrawingState()), before);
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
test("drawing clear and natural supplemental English take the same local route in video plus screen mode", async (t) => {
  const f = desktop(t);
  f.harness.callDrawingState(true);
  await f.harness.submit("画个圣诞树");
  await f.harness.submit("OK 写一个Merry Christmas在圣诞树的上面");
  await f.harness.submit("清除屏幕上的圣诞树");
  assert.equal(f.harness.inkState().length, 1);
  assert.equal(f.harness.inkState()[0].artKind, "letters");
  await f.harness.submit("清除画画");
  assert.equal(f.harness.inkState().length, 0);
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ask"));
});
test("explicit call decoration clearing does not delete completed desktop ink", async (t) => {
  const f = desktop(t);
  f.harness.callDrawingState(true);
  await f.harness.submit("画圣诞树");
  await f.harness.submit("在通话里画爱心");
  await f.harness.submit("清除通话里的爱心");
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ask"));
  assert.equal(f.harness.inkState().length, 1);
  await f.harness.submit("清除圣诞树", {}, { id: "guest", role: "guest" });
  assert.equal(f.harness.inkState().length, 1);
});
test("location hints use a camera snapshot, are read-only, and clear on the next owner turn", async (t) => {
  const f = desktop(t, {
    marker: { target: "杯子", source: "camera", shape: "circle" },
    locate: async () => ({ box: [100, 200, 80, 60] }),
  });
  f.harness.locationSetup();
  await f.harness.submit("视频里的杯子在哪儿");
  await tick();
  const hint = f.ui.find((r) => r[1] === "locationHint" && r[2]);
  assert(hint);
  assert.equal(hint[2].ttl, 2500);
  assert.equal(hint[2].width, 640);
  assert(f.calls.some((c) => c[0] === "ask" && c[1] === "视频里的杯子在哪儿"));
  await f.harness.submit("写字母 ABC");
  assert.equal(f.ui.filter((r) => r[1] === "locationHint").at(-1)[2], null);
});
test("the logged polite lamp request uses the camera marker lane, never a chat denial", async (t) => {
  let target;
  const f = desktop(t, {
    marker: { target: "那个吊灯", source: "camera", shape: "box" },
    locate: async (_route, _image, text) => {
      target = text;
      return { box: [380, 190, 600, 70] };
    },
  });
  f.harness.locationSetup();
  await f.harness.submit("你能框出 那个吊灯的位置");
  await tick();
  assert.equal(target, "那个吊灯");
  assert(f.ui.some((r) => r[1] === "locationHint" && r[2]?.ttl === 2500));
  assert(
    f.calls.some((c) => c[0] === "ask" && c[1] === "你能框出 那个吊灯的位置"),
  );
  assert.equal(f.harness.callDrawingState().callAssist, false);
});
test("cancelled localization cannot show a late box after a newer turn", async (t) => {
  let finish;
  const f = desktop(t, {
    marker: { target: "杯子", source: "camera", shape: "circle" },
    locate: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  f.harness.locationSetup();
  const pending = f.harness.submit("视频里的杯子在哪儿");
  await tick();
  assert(finish);
  await f.harness.submit("写字母 ABC");
  finish({ box: [10, 20, 50, 60] });
  await pending;
  assert(!f.ui.some((r) => r[1] === "locationHint" && r[2]));
});
test("camera hint expires at 2.5 seconds without ending capture", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = desktop(t, {
    marker: { target: "杯子", source: "camera", shape: "circle" },
    locate: async () => ({ box: [100, 200, 80, 60] }),
  });
  f.harness.locationSetup();
  await f.harness.submit("摄像头里杯子在哪");
  await tick();
  assert(f.ui.some((r) => r[1] === "locationHint" && r[2]));
  t.mock.timers.tick(2499);
  assert(f.ui.filter((r) => r[1] === "locationHint").at(-1)[2]);
  t.mock.timers.tick(1);
  assert.equal(f.ui.filter((r) => r[1] === "locationHint").at(-1)[2], null);
  assert.equal(f.harness.callDrawingState().cameraOn, true);
});
test("desktop marker lasts three seconds and an older timer cannot erase a replacement", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = desktop(t);
  f.harness.installMarks((row) => f.calls.push(row));
  f.harness.markBox();
  t.mock.timers.tick(2000);
  f.harness.markBox();
  const cleared = () =>
    f.calls.some(
      (c) => Array.isArray(c) && c[0] === "mark-ipc" && c[1] === "clear",
    );
  t.mock.timers.tick(2999);
  assert.equal(cleared(), false);
  t.mock.timers.tick(1);
  assert.equal(cleared(), true);
});
test("camera mode switch invalidates an in-flight marker without giving a guest control", async (t) => {
  let finish;
  const f = desktop(t, {
    marker: { target: "杯子", source: "camera", shape: "circle" },
    locate: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  f.harness.locationSetup();
  const pending = f.harness.submit("视频里的杯子在哪");
  await tick();
  await f.harness.submit("清除画画", {}, { id: "guest", role: "guest" });
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ink"));
  await f.harness.changeCall({ camera: false });
  finish({ box: [100, 200, 80, 60] });
  await pending;
  assert(!f.ui.some((r) => r[1] === "locationHint" && r[2]));
});
test("unspecified lettering routes the answer once, then preserves case without the drawing planner", async (t) => {
  const f = desktop(t, { questionReview: async () => "reply" });
  await f.harness.submit("写英文字母");
  assert(f.harness.pendingQuestion());
  f.ipcMain.emit("command", f.harness.sender(), "AbCd");
  await tick();
  const ink = f.calls.filter((c) => Array.isArray(c) && c[0] === "ink");
  assert.equal(ink.at(-1)[1].text, "AbCd");
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ask"));
});
test("Chinese name pinyin keeps the complete name and remains a local drawing in a mixed call", async (t) => {
  const names = [];
  const f = desktop(t, {
    romanize: (name) => {
      names.push(name);
      return ["zhang", "san"];
    },
  });
  f.harness.callDrawingState(true, true);
  await f.harness.submit("在屏幕上写张三的拼音");
  assert.deepEqual(names, ["张三"]);
  assert.equal(
    f.calls.filter((c) => Array.isArray(c) && c[0] === "ink").at(-1)[1].text,
    "zhang san",
  );
  assert(!f.calls.some((c) => Array.isArray(c) && c[0] === "ask"));
  await f.harness.submit("写拼音");
  assert(f.harness.pendingQuestion());
  f.ipcMain.emit("command", f.harness.sender(), "好的");
  await tick();
  assert.deepEqual(names, ["张三"]);
  assert.equal(
    f.calls.filter((c) => Array.isArray(c) && c[0] === "ink").length,
    1,
  );
  await f.harness.submit("写张三的拼音", {}, { id: "guest", role: "guest" });
  assert.deepEqual(names, ["张三"]);
});

function hintCapture(display, onFrame = () => {}) {
  const state = { frames: 0, stopped: 0 };
  return {
    state,
    Capture: class {
      displays() {
        return [display];
      }
      select(index) {
        assert.equal(index, 1);
        this.display = display;
      }
      fence() {}
      async frame() {
        const count = ++state.frames;
        await onFrame(count);
        return {
          images: ["screen-frame-" + count],
          meta: { frameTime: count },
        };
      }
      stop() {
        state.stopped++;
      }
    },
  };
}
test("desktop localization during a camera call uses the original fresh target and the chosen external display", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const display = {
    id: 2,
    bounds: { x: -1920, y: 40, width: 1920, height: 1080 },
    scaleFactor: 2,
  };
  const captured = hintCapture(display);
  let target, checked;
  const f = desktop(t, {
    marker: { target: "搜索按钮", source: "screen", shape: "circle" },
    capture: captured.Capture,
    matchingDisplay: () => display,
    locate: async (_route, image, text) => {
      target = text;
      assert.equal(image, "screen-frame-1");
      return { box: [200, 300, 100, 80] };
    },
    sameTarget: (_native, before, after, box) => {
      checked = { before, after, box };
      return true;
    },
  });
  f.harness.locationSetup(true);
  f.harness.installMarks((row) => f.calls.push(row));
  await f.harness.submit("圈出屏幕上的搜索按钮");
  await tick();
  assert.equal(target, "搜索按钮");
  assert.deepEqual(checked, {
    before: "screen-frame-1",
    after: "screen-frame-2",
    box: [200, 300, 100, 80],
  });
  const marker = f.calls.find((c) => c[0] === "mark-ipc" && c[1] === "mark");
  assert(marker);
  assert.equal(marker[2].action, "circle");
  assert.equal(marker[2].location, true);
  assert.equal(marker[2].x, 200);
  assert.equal(marker[2].w, 100);
  const placed = f.calls.find((c) => c[0] === "mark-bounds")[1];
  assert.deepEqual(JSON.parse(JSON.stringify(placed)), display.bounds);
  assert.equal(captured.state.stopped, 1);
  assert(!f.ui.some((r) => r[1] === "locationHint" && r[2]));
  assert(
    f.calls.some((c) => c[0] === "ask" && c[1] === "圈出屏幕上的搜索按钮"),
  );
  t.mock.timers.tick(3000);
  assert(f.calls.some((c) => c[0] === "mark-ipc" && c[1] === "clear"));
});
test("moving displays during the final screenshot cannot reveal a marker on the old screen", async (t) => {
  const first = {
    id: 2,
    bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
    scaleFactor: 1,
  };
  const second = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1000, height: 800 },
    scaleFactor: 2,
  };
  let display = first;
  const captured = hintCapture(first, (count) => {
    if (count === 2) display = second;
  });
  const f = desktop(t, {
    marker: { target: "按钮", source: "screen", shape: "circle" },
    capture: captured.Capture,
    matchingDisplay: () => display,
    locate: async () => ({ box: [100, 100, 80, 60] }),
  });
  f.harness.locationSetup(true);
  f.harness.installMarks((row) => f.calls.push(row));
  await f.harness.submit("圈出桌面上的按钮");
  await tick();
  assert.equal(captured.state.frames, 2);
  assert.equal(captured.state.stopped, 1);
  assert(!f.calls.some((c) => c[0] === "mark-ipc" && c[1] === "mark"));
});
test("changed target pixels reject desktop localization without drawing a fallback circle", async (t) => {
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    scaleFactor: 1,
  };
  const captured = hintCapture(display);
  const f = desktop(t, {
    marker: { target: "按钮", source: "screen", shape: "circle" },
    capture: captured.Capture,
    matchingDisplay: () => display,
    sameTarget: () => false,
    locate: async () => ({ box: [100, 100, 80, 60] }),
  });
  f.harness.locationSetup();
  f.harness.installMarks((row) => f.calls.push(row));
  await f.harness.submit("圈出桌面上的按钮");
  await tick();
  assert.equal(captured.state.stopped, 1);
  assert(!f.calls.some((c) => c[0] === "mark-ipc" && c[1] === "mark"));
  assert(
    f.ui.some((r) => r[1] === "status" && /target area changed/.test(r[2])),
  );
});

test("explicit owner setup request switches out of a call without enabling input", async (t) => {
  const f = desktop(t, { gameSetup: true });
  f.harness.callDrawingState(true, true);
  await f.harness.submit("开启游戏模式", {}, { id: "owner", role: "owner" });
  assert.equal(f.harness.callDrawingState().callMode, false);
  assert.equal(f.calls.filter(([name]) => name === "game-open").length, 1);
  const state = f.ui.findLast(
    ([channel, name]) => channel === "ui" && name === "game",
  )?.[2];
  assert.equal(state?.phase, "setup");
  assert.equal(state?.canActivate, false);
  assert.equal(
    f.calls.some(([name]) => ["move", "click", "press"].includes(name)),
    false,
  );
});

test("guest and busy call cannot trigger a game-mode handoff", async (t) => {
  const f = desktop(t, { gameSetup: true });
  f.harness.callDrawingState(true, true);
  await f.harness.submit("开启游戏模式", {}, { id: "guest", role: "guest" });
  assert.equal(f.harness.callDrawingState().callMode, true);
  f.harness.setBusy(true);
  await f.harness.submit("开启游戏模式", {}, { id: "owner", role: "owner" });
  assert.equal(f.harness.callDrawingState().callMode, true);
  assert.equal(
    f.calls.some(([name]) => name === "game-open"),
    false,
  );
});

test("natural observation requests reach the decision model instead of a literal shortcut losing marker intent", async (t) => {
  const f = desktop(t);
  f.harness.observationSetup(async () =>
    assert.fail("No subscription receipt yet"),
  );
  for (const text of [
    "持续观察：石头剪刀布只圈赢家不要说话",
    "请你当石头剪刀布裁判，只框赢家",
  ]) {
    await f.harness.submit(text);
    assert.equal(f.harness.observationState().active, false);
    assert(
      f.calls.some(
        (call) => Array.isArray(call) && call[0] === "ask" && call[1] === text,
      ),
    );
  }
});

test("admitted camera subscription owns a scoped goal, advances from frames, and is cancelled by owner stop", async (t) => {
  const f = desktop(t);
  f.harness.observationSetup(async () => ({
    phase: "event",
    key: "left-paper-right-rock",
    confirmations: 2,
    message: "左手赢。",
  }));
  f.harness.observationStart("我两只手玩石头剪刀布，每轮告诉我谁赢。");
  assert.equal(f.harness.observationState().active, true);
  assert.equal(
    f.harness.observationState().goal.scope,
    "call:observation:owner",
  );
  await f.harness.observationFrame(1);
  await f.harness.observationFrame(2);
  assert.ok(f.ui.some((args) => JSON.stringify(args).includes("左手赢。")));
  assert.equal(
    f.calls.filter((call) => Array.isArray(call) && call[0] === "ask").length,
    0,
  );
  await f.harness.submit("停止持续观察");
  assert.equal(f.harness.observationState().active, false);
  assert.equal(f.harness.observationState().goal.status, "cancelled");
});
test("guest cannot enable continuous observation or grant desktop control", async (t) => {
  const f = desktop(t);
  f.harness.observationSetup(async () => assert.fail("No VLM should run"));
  await f.harness.submit(
    "持续观察：帮我点击游戏",
    {},
    { id: "guest", role: "guest", name: "" },
  );
  assert.equal(f.harness.observationState().active, false);
});

test("actual main wiring keeps a camera observation Goal across ordinary chat and desktop assist changes", async (t) => {
  const f = desktop(t);
  let observed = 0;
  f.harness.observationSetup(async () => {
    observed++;
    return { phase: "waiting", key: "", message: "" };
  });
  f.harness.observationStart("等待两只手摆好姿势。");
  const before = f.harness.observationState().goal.id;
  await f.harness.submit("说一句简短的问候");
  assert.equal(f.harness.observationState().active, true);
  assert.equal(f.harness.observationState().goal.id, before);
  await f.harness.changeCall({ assist: true });
  await f.harness.observationFrame(1);
  assert.equal(observed, 0, "resident scene needs a real two-frame pair");
  await f.harness.observationFrame(2);
  assert.equal(observed, 1);
  assert.equal(f.harness.observationState().active, true);
  await f.harness.changeCall({ assist: false });
  await f.harness.observationFrame(3);
  assert.equal(observed, 2);
  await f.harness.changeCall({ camera: false });
  assert.equal(f.harness.observationState().active, false);
});

test("resident camera wiring can judge frames without another ASR turn, then follow a different typed game", async (t) => {
  const f = desktop(t);
  const inputs = [];
  f.harness.observationSetup(
    async (_route, _frame, _objective, _signal, options) => {
      const text = options.context.latestInput?.text;
      inputs.push(text);
      return {
        phase: "event",
        key: text?.includes("数手指") ? "fingers-three" : "rock-scissors",
        message: text?.includes("数手指") ? "三根手指。" : "石头赢了。",
        confirmations: 2,
      };
    },
  );
  await f.harness.submit("咱们猜拳，你当裁判");
  assert.equal(f.harness.state().voice, false);
  f.harness.residentCameraFrame(1);
  f.harness.residentCameraFrame(2);
  await tick();
  assert(inputs.includes("咱们猜拳，你当裁判"));
  assert(!f.ui.some((row) => JSON.stringify(row).includes("石头赢了。")));
  f.harness.setBusy(false); // Foreground acknowledgement finishes, eye did not wait for it.
  f.harness.observationFlush();
  await tick();
  assert(f.ui.some((row) => JSON.stringify(row).includes("石头赢了。")));
  assert.equal(f.calls.filter((row) => row?.[0] === "ask").length, 1);

  await f.harness.submit("改成数手指，看我伸了几根");
  f.harness.residentCameraFrame(3);
  await tick();
  assert(inputs.includes("改成数手指，看我伸了几根"));
  f.harness.setBusy(false);
  f.harness.observationFlush();
  await tick();
  assert(f.ui.some((row) => JSON.stringify(row).includes("三根手指。")));
  assert.equal(f.calls.filter((row) => row?.[0] === "ask").length, 2);
  assert.equal(f.harness.state().voice, false);
  assert.equal(f.harness.observationState().active, true);
});

test("actual main dual perception uses admitted text without ASR and survives microphone opt-out", async (t) => {
  const f = desktop(t);
  f.harness.configureCallContext({ assist: true, camera: true });
  const seen = [];
  f.harness.perceptionSetup(async (route, frame, context) => {
    seen.push(context);
    return {
      summary: "visible scene",
      facts: ["visible object"],
      uncertainty: "",
    };
  });
  assert.equal(f.harness.perceptionFrame("screen", 1), true);
  assert.equal(f.harness.perceptionFrame("camera", 1), true);
  assert.equal(f.harness.perceptionFrame("camera", 2), true);
  await tick();
  assert.equal(f.harness.perceptionRecords(["screen", "camera"]).length, 2);
  await f.harness.submit("看看这个物体");
  await tick();
  assert(
    seen.some((row) =>
      row.inputs.some((input) => input.text === "看看这个物体"),
    ),
  );
  await f.handlers.get("voiceStop")(f.harness.sender());
  assert.equal(f.harness.state().voice, false);
  assert.equal(f.harness.perceptionRecords(["screen", "camera"]).length, 2);
  await f.harness.changeCall({ assist: false });
  assert.equal(f.harness.perceptionRecords(["screen"]).length, 0);
  assert.equal(f.harness.perceptionRecords(["camera"]).length, 1);
});

test("actual main dispatches text before delayed eyes finish and never carries their superseded target facts", async (t) => {
  const f = desktop(t);
  f.harness.configureCallContext({ assist: true, camera: true });
  const jobs = [];
  f.harness.perceptionSetup((_route, _frame, context) => {
    const pending = Promise.withResolvers();
    jobs.push({ ...pending, context });
    return pending.promise;
  });
  f.harness.perceptionFrame("screen", 1);
  f.harness.perceptionFrame("camera", 1);
  f.harness.perceptionFrame("camera", 2);
  await tick();
  assert.equal(jobs.length, 2);
  await f.harness.submit("查看第二个物体");
  assert(f.calls.some((c) => Array.isArray(c) && c[0] === "ask"));
  for (const job of jobs.slice())
    job.resolve({
      summary: "two objects in view",
      facts: ["old target"],
      uncertainty: "",
    });
  await tick();
  f.harness.perceptionFrame("camera", 3);
  await tick();
  assert.equal(jobs.length, 4);
  const first = f.harness.perceptionRecords(["screen", "camera"]);
  assert.equal(first.length, 2);
  assert(first.every((r) => !r.contextMatched && r.facts.length === 0));
  for (const job of jobs.slice(2)) {
    assert(job.context.inputs.some((r) => r.text === "查看第二个物体"));
    job.resolve({
      summary: "two objects in view",
      sceneFacts: ["second object"],
      facts: ["second object"],
      uncertainty: "",
    });
  }
  await tick();
  const next = f.harness.perceptionRecords(["screen", "camera"]);
  assert.equal(next.length, 2);
  assert(next.every((r) => r.contextMatched));
  assert.equal(
    next.find((r) => r.source === "screen").facts[0],
    "second object",
  );
  assert.equal(
    next.find((r) => r.source === "camera").sceneFacts[0],
    "second object",
  );
  assert.equal(next.find((r) => r.source === "camera").facts.length, 0);
});

test("startup restores an opted-in resident screen before the first text request without enabling ASR", (t) => {
  const f = desktop(t);
  f.harness.setRealtime(false);
  const state = f.harness.residentStartup();
  assert.equal(state.running, true);
  assert.equal(state.voice, false);
  assert.equal(
    f.calls.some((c) => Array.isArray(c) && c[0] === "ask"),
    false,
  );
});

test("camera perception continues during TTS without interrupting it to announce a result", async (t) => {
  const f = desktop(t);
  let observed = 0;
  f.harness.observationSetup(async () => {
    observed++;
    return {
      phase: "event",
      key: "round",
      message: "左手赢。",
      confirmations: 2,
    };
  });
  f.harness.observationStart("我两只手玩石头剪刀布，每轮告诉我谁赢。");
  f.harness.setSpeaking(true);
  await f.harness.observationFrame(1);
  await f.harness.observationFrame(2);
  assert.equal(observed, 1); // Two timestamped frames in one judgement request.
  assert.equal(
    f.ui.some((args) => JSON.stringify(args).includes("左手赢。")),
    false,
  );
  f.harness.setSpeaking(false);
  assert.equal(f.harness.observationFlush(), true);
  assert(f.ui.some((args) => JSON.stringify(args).includes("左手赢。")));
  assert.equal(f.harness.observationFlush(), false);
  assert.equal(
    f.calls.some((c) => Array.isArray(c) && c[0] === "ask"),
    false,
  );
});

test("stopping a preview during voice/model loading prevents late speech", async (t) => {
  const f = desktop(t);
  const said = [];
  f.harness.stubSystemVoices((v) => said.push(v));
  let resolve;
  const pending = new Promise((r) => (resolve = r));
  f.harness.delayPreviewVoices(pending);
  const opening = f.handlers.get("previewVoice")(f.harness.sender(), {
    voice: "Tingting",
  });
  await f.handlers.get("previewVoice")(f.harness.sender(), { stop: true });
  resolve([{ name: "Tingting", locale: "zh-CN" }]);
  await opening;
  assert.equal(said.length, 0);
});

test("camera switching preserves a screen worker, text question and independent narration", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.configureCallContext({ assist: true, camera: true });
  const run = f.harness.beginWork(["screen", "control"]);
  const token = f.harness.goalState();
  f.harness.setSpeaking(true);
  const waiting = f.harness
    .question({ question: "Which one?", options: ["A", "B"] })
    .catch(() => {});
  await f.harness.changeCall({ camera: false });
  assert.equal(run.signal.aborted, false);
  assert.equal(f.harness.speaking(), true);
  assert(f.harness.pendingQuestion());
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.goalState().id, token.id);
  assert.equal(f.harness.goalState().revision, token.revision);
  assert.equal(
    f.harness.callSnapshot().revision,
    0,
    "camera changes do not move desktop coordinates",
  );
  run.work.close();
  f.harness.cancelQuestion();
  await waiting;
});

test("camera opt-out cancels dependent inference without closing the microphone", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.configureCallContext({ camera: true });
  const run = f.harness.beginWork(["camera", "call"], {
    scope: "call:1:owner",
  });
  await f.harness.changeCall({ camera: false });
  assert.equal(run.signal.aborted, true);
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.callSnapshot().active, true);
});

test("hanging up retains ASR and unrelated non-call work", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.configureCallContext({ camera: false });
  const run = f.harness.beginWork([]);
  f.harness.setSpeaking(true);
  await f.harness.changeCall({ active: false });
  assert.equal(f.harness.callSnapshot().active, false);
  assert.equal(f.harness.state().voice, true);
  assert.equal(run.signal.aborted, false);
  assert.equal(f.harness.speaking(), true);
  run.work.close();
});

test("screen opt-out preserves microphone, text work, pending question and TTS without recycling the client", async (t) => {
  const f = desktop(t);
  await f.voice();
  const run = f.harness.beginWork([], { scope: "text:owner" });
  const originalEpoch = f.harness.state().epoch;
  f.harness.setSpeaking(true);
  const pending = f.harness
    .question({ question: "Which topic?", options: ["A", "B"] })
    .catch(() => {});
  f.harness.setBusy(true);
  const setting = await f.handlers.get("vision")(f.harness.sender(), false);
  assert.equal(setting.visionEnabled, false);
  assert.equal(run.signal.aborted, false);
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.state().live, true);
  assert.equal(f.harness.state().epoch, originalEpoch);
  assert.equal(f.harness.speaking(), true);
  assert(f.harness.pendingQuestion());
  assert(!f.calls.includes("interrupt"));
  run.work.close();
  f.harness.cancelQuestion();
  await pending;
});

test("screen opt-out cancels a screen worker but leaves the ASR lane running", async (t) => {
  const f = desktop(t);
  await f.voice();
  const run = f.harness.beginWork(["screen", "control"]);
  await f.handlers.get("vision")(f.harness.sender(), false);
  assert.equal(run.signal.aborted, true);
  assert.equal(f.harness.state().voice, true);
});

test("a new owner drawing cancels an old page translation without publishing text or TTS", async (t) => {
  const f = desktop(t);
  const started = Promise.withResolvers(),
    late = Promise.withResolvers();
  const spoken = [];
  f.harness.pageSetup(
    async () => ({ title: "old page" }),
    () => {
      started.resolve();
      return late.promise;
    },
  );
  f.harness.captionQueue((text) => spoken.push(text));
  const pending = f.harness.pageStart();
  await started.promise;
  await f.harness.submit("在屏幕上画圣诞树");
  assert.equal(await pending, false);
  late.resolve({ translation: "obsolete translation" });
  await tick();
  assert.equal(f.harness.pageWorkers(), 0);
  assert(
    !f.ui.some(
      ([, kind, data]) =>
        kind === "translation" && data?.translation === "obsolete translation",
    ),
  );
  assert.deepEqual(spoken, []);
});

test("stopping page translation cannot report a connection failure or enqueue late speech", async (t) => {
  const f = desktop(t);
  const started = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.harness.pageSetup(
    () => {
      started.resolve();
      return late.promise;
    },
    () => assert.fail(),
  );
  const pending = f.harness.pageStart();
  await started.promise;
  await f.harness.pageStop();
  assert.equal(await pending, false);
  late.resolve({ title: "old" });
  await tick();
  assert(
    !f.ui.some(([, , data]) => /Page translation failed/.test(String(data))),
  );
});

test("disabling ASR leaves an explicit page translation alive", async (t) => {
  const f = desktop(t);
  await f.voice();
  const started = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.harness.pageSetup(
    async () => ({ title: "page" }),
    () => {
      started.resolve();
      return late.promise;
    },
  );
  const pending = f.harness.pageStart();
  await started.promise;
  await f.handlers.get("voiceStop")(f.harness.sender());
  late.resolve({ translation: "current translation" });
  assert.equal(await pending, true);
  assert(
    f.ui.some(
      ([, kind, data]) =>
        kind === "translation" && data?.translation === "current translation",
    ),
  );
});

test("AX screen semantics normalize on the captured external display, not primary display", async (t) => {
  const display = {
    id: 2,
    bounds: { x: -1440, y: -120, width: 1440, height: 900 },
    scaleFactor: 2,
  };
  const f = desktop(t, {
    semanticSnapshot: async () => ({
      window: "w",
      controls: [
        {
          id: "b",
          role: "button",
          name: "Send",
          x: -760,
          y: 305,
          width: 80,
          height: 50,
        },
      ],
    }),
  });
  f.harness.analysisContext("Mail", display);
  const result = await f.harness.screenAnalysis({
    app: "Mail",
    displayId: 2,
    displayBounds: display.bounds,
    scaleFactor: 2,
  });
  assert.deepEqual(
    result.controls.map((row) => Array.from(row)),
    [["button", "Send", 500, 500]],
  );
  assert.equal(f.harness.pageWorkers(), 0);
});

test("screen analysis passes cancellation to AX and never falls through to OCR after source closure", async (t) => {
  const started = Promise.withResolvers(),
    late = Promise.withResolvers();
  let signal;
  const f = desktop(t, {
    semanticSnapshot: (options) => {
      signal = options.signal;
      started.resolve();
      return late.promise;
    },
  });
  f.harness.analysisContext("Mail", {
    id: 1,
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    scaleFactor: 1,
  });
  const pending = f.harness.screenAnalysis({ app: "Mail" });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await started.promise;
  f.harness.resetWebContext();
  await rejected;
  assert(signal.aborted);
  late.resolve({ window: "old", controls: [] });
  assert.equal(f.harness.pageWorkers(), 0);
});

test("web memory never presents an unobserved latest cached page as the current browser", async (t) => {
  const f = desktop(t);
  f.harness.browserContext("/Applications/Safari.app");
  await f.harness.cacheWeb(
    "https://example.test/old",
    "<title>Old</title><p>data</p>",
  );
  assert.equal(f.harness.cachedWeb(), null);
});

test("late active-tab observation cannot attach an old browser page after app switch", async (t) => {
  const started = Promise.withResolvers(),
    late = Promise.withResolvers();
  const f = desktop(t, {
    readTab: () => {
      started.resolve();
      return late.promise;
    },
  });
  f.harness.browserContext("/Applications/Safari.app");
  await f.harness.cacheWeb(
    "https://example.test/old",
    "<title>Old</title><p>data</p>",
  );
  f.harness.warmWeb();
  const keepAlive = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(keepAlive));
  await started.promise;
  f.harness.browserContext("/Applications/Google Chrome.app");
  late.resolve({ url: "https://example.test/old" });
  await tick();
  assert.equal(f.harness.cachedWeb(), null);
});

test("typed local drawing clears old narration and the busy UI without muting ASR/TTS", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.setReplies(true);
  f.harness.setSpeaking(true);
  f.harness.setBusy(true);
  f.fake.pilot.run = new AbortController();
  await f.harness.submit("在屏幕上画圣诞树");
  assert.equal(f.harness.speaking(), false);
  assert.equal(f.harness.state().busy, false);
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.state().speakReplies, true);
});

test("main-process ink keeps owner admission across a guest turn but rejects same-scope replacement and moved displays", async (t) => {
  const f = desktop(t);
  const token = f.harness.inkAdmission("text:owner");
  f.harness.switchInkSpeaker("guest", "call:0:guest");
  assert.match((await f.harness.inkCommit(token)).message, /cleared|清除/);
  f.harness.switchInkSpeaker("owner", "text:owner");
  await assert.rejects(f.harness.inkCommit(token), { name: "AbortError" });
  const moved = f.harness.inkAdmission("text:owner");
  f.harness.moveInkDisplay();
  await assert.rejects(f.harness.inkCommit(moved), { name: "AbortError" });
  f.harness.switchInkSpeaker("guest", "call:0:guest");
  const guest = f.harness.inkAdmission("call:0:guest");
  f.harness.switchInkSpeaker("owner", "text:owner");
  await assert.rejects(f.harness.inkCommit(guest), { name: "AbortError" });
});

test("ink semantic denial and a superseding turn cannot change the screen", async (t) => {
  const denied = desktop(t, {
    inkRequested: async (_route, text) => {
      assert.equal(text, "我只是说你能在屏幕上显示字幕");
      return false;
    },
  });
  const result = await denied.harness.inkCommit(
    denied.harness.inkAdmission(),
    "我只是说你能在屏幕上显示字幕",
  );
  assert.equal(result.applied, false);
  assert(!denied.calls.some((r) => r[0] === "ink"));
  let resolve;
  const late = desktop(t, {
    inkRequested: () => new Promise((r) => (resolve = r)),
  });
  const pending = late.harness.inkCommit(
    late.harness.inkAdmission("text:owner"),
  );
  late.harness.switchInkSpeaker("owner", "text:owner");
  resolve(true);
  await assert.rejects(pending, { name: "AbortError" });
  assert(!late.calls.some((r) => r[0] === "ink"));
});

test("an owner's local drawing after a guest conversation uses this submitter, not the previous env speaker", async (t) => {
  const f = desktop(t);
  f.harness.switchInkSpeaker("guest", "call:0:guest");
  await f.harness.submit("在屏幕上画圣诞树");
  assert(f.calls.some((row) => row[0] === "ink" && row[1]?.kind === "tree"));
  const count = f.calls.filter((row) => row[0] === "ink").length;
  await f.harness.submit("清除画画", undefined, { id: "guest", role: "guest" });
  assert.equal(f.calls.filter((row) => row[0] === "ink").length, count);
});

test("native preselection keeps its marker but never displaces an active input lease", async (t) => {
  const f = desktop(t),
    moves = [],
    marks = [];
  f.harness.installMarks((value) => marks.push(value));
  f.harness.pointerMoves((point) => moves.push(point));
  const lease = await f.harness.inputLease();
  f.harness.preselect({ x: 100, y: 100 });
  assert.equal(moves.length, 0);
  assert(marks.some((row) => row[0] === "mark-ipc"));
  lease.release();
  f.harness.preselect({ x: 200, y: 200 });
  assert.equal(moves.length, 1);
  const cancelled = new AbortController();
  cancelled.abort();
  f.harness.preselect({ x: 300, y: 300 }, cancelled.signal);
  assert.equal(moves.length, 1);
});

test("main-process foreground evidence never falls back to the app remembered behind our bar", (t) => {
  const f = desktop(t);
  for (const pid of [100, 0, undefined]) {
    const labels = f.harness.foregroundLabels(pid);
    assert.equal(labels.context, "Mail");
    assert.equal(labels.evidence, null);
  }
  assert.equal(f.harness.foregroundLabels(200).evidence, "Mail");
  f.harness.callDrawingState(true, false);
  assert.equal(f.harness.foregroundLabels(200).evidence, null);
});
test("standalone camera PiP IPC is sender-bound, survives assist changes, closes with camera without hanging up", async (t) => {
  const f = desktop(t);
  await f.harness.changeCall({ active: true, camera: true, assist: false });
  let win;
  const pip = f.harness.pipSetup((bounds) => {
    win = new EventEmitter();
    win.webContents = new EventEmitter();
    win.webContents.mainFrame = {};
    win.frames = [];
    win.webContents.send = (...args) => win.frames.push(args);
    Object.assign(win, {
      isDestroyed: () => !!win.destroyed,
      setFocusable() {},
      setContentProtection() {},
      setIgnoreMouseEvents() {},
      showInactive() {},
      getBounds: () => bounds,
      destroy() {
        this.destroyed = true;
        this.emit("closed");
      },
    });
    return win;
  });
  const handle = f.handlers.get("cameraPip"),
    main = f.harness.sender();
  assert.throws(() => handle({ ...main, senderFrame: {} }, { action: "open" }));
  const opened = handle(main, { action: "open" });
  win.webContents.emit("did-finish-load");
  const packet = {
    epoch: opened.epoch,
    sequence: 1,
    image: "data:image/jpeg;base64,AAAA",
  };
  f.ipcMain.emit("cameraPipFrame", { ...main, senderFrame: {} }, packet);
  assert.equal(win.frames.length, 0);
  f.ipcMain.emit("cameraPipFrame", main, packet);
  assert.equal(win.frames.length, 1);
  f.ipcMain.emit(
    "cameraPipAck",
    { sender: win.webContents, senderFrame: {} },
    packet,
  );
  assert(pip.inflight);
  f.ipcMain.emit(
    "cameraPipAck",
    { sender: win.webContents, senderFrame: win.webContents.mainFrame },
    packet,
  );
  assert.equal(pip.inflight, null);
  await f.harness.changeCall({ assist: true });
  assert.equal(pip.snapshot().open, true);
  assert.throws(() =>
    handle(
      { sender: win.webContents, senderFrame: win.webContents.mainFrame },
      { action: "open" },
    ),
  );
  handle(
    { sender: win.webContents, senderFrame: win.webContents.mainFrame },
    { action: "close" },
  );
  assert.equal(f.harness.callSnapshot().active, true);
  assert.equal(f.harness.callSnapshot().camera, true);
  handle(main, { action: "open" });
  await f.harness.changeCall({ camera: false });
  assert.equal(pip.snapshot().open, false);
  assert.equal(f.harness.callSnapshot().active, true);
});

test("enrolled guests may lower ongoing call narration but cannot cancel it or submit desktop input", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.configureCallContext({ assist: true });
  f.harness.setOthers(true);
  f.harness.setOwner({
    known: true,
    owner: false,
    speakerId: "guest-1",
    score: 0.9,
  });
  f.harness.setSpeaking(true);
  const cb = f.harness.callbacks();
  cb.begin({ first: true });
  cb.caption("等一下，我说句话");
  assert.equal(f.harness.playbackState().ducked, true);
  assert.equal(f.harness.speaking(), true);
  await cb.final("等一下，我说句话", {});
  assert.equal(f.harness.playbackState().ducked, false);
  assert.equal(f.harness.speaking(), true);
  assert(!f.calls.some((row) => row === "interrupt" || row?.[0] === "ask"));
});

test("admission logs preserve unknown-identity causes without assigning owner authority or changing gates", async (t) => {
  const f = desktop(t);
  await f.voice();
  const rows = [];
  f.harness.recordDiagnostics(rows);
  for (const reason of ["short", "quiet", "budget", "failed"]) {
    f.harness.setOwner({ known: false, owner: true, reason, score: 0 });
    const cb = f.harness.callbacks();
    cb.begin({ first: true });
    await cb.final("往下滑一点", {});
    const admitted = rows
      .filter((row) => row.event === "voice-admission")
      .at(-1);
    assert.equal(admitted.state, "rejected");
    assert.equal(admitted.reason, "identity-pending");
    assert.equal(admitted.identityReason, reason);
    assert.equal(admitted.known, false);
    assert.equal(admitted.owner, undefined);
    assert.equal(typeof admitted.media.playing, "boolean");
  }
  assert(!f.calls.some((row) => row === "interrupt" || row?.[0] === "ask"));
});

test("screen-off scroll shortcut posts at the actual pointer and reports unverified, never captures or claims Done", async (t) => {
  const f = desktop(t);
  const diagnostics = [],
    history = [];
  f.harness.recordDiagnostics(diagnostics);
  f.harness.scrollHistory((state) => history.push(state));
  assert.equal(
    f.harness.localScrollSetup({}, (row) => f.calls.push(row)),
    false,
  );
  await f.harness.submit("这个网页往下滑动一点");
  const sent = f.calls.filter((row) => row?.[0] === "native-scroll");
  assert.equal(sent.length, 1, JSON.stringify({ calls: f.calls, ui: f.ui }));
  assert.equal(sent[0][1], 200);
  assert.equal(sent[0][2], 0);
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0][3])), { x: 0, y: 0 });
  assert(!f.calls.some((row) => row?.[0] === "ask"));
  assert(!f.ui.some((row) => row[1] === "capture"));
  assert.equal(history.at(-1), "unverified");
  assert(
    diagnostics.some(
      (row) => row.event === "action" && row.scroll?.state === "dispatched",
    ),
  );
  assert(
    diagnostics.some(
      (row) =>
        row.event === "task" &&
        row.fastPath === "shortcut" &&
        row.state === "unverified",
    ),
  );
  assert(
    !diagnostics.some(
      (row) => row.event === "task" && row.state === "completed",
    ),
  );
  assert(
    f.ui.some(
      (row) => row[1] === "status" && /Scroll sent|已在鼠标处发送/.test(row[2]),
    ),
  );
});
test("Live screen keeps the same scroll request on the visual planner path", async (t) => {
  const f = desktop(t);
  assert.equal(
    f.harness.localScrollSetup({ visual: true }, (row) => f.calls.push(row)),
    true,
  );
  await f.harness.submit("这个网页往下滑动一点");
  assert(!f.calls.some((row) => row?.[0] === "native-scroll"));
  assert(
    f.calls.some(
      (row) => row?.[0] === "ask" && row[1] === "这个网页往下滑动一点",
    ),
  );
});
test("screen-off scroll never posts to AnyDive when no external focus is available", async (t) => {
  const f = desktop(t);
  f.harness.localScrollSetup({ focus: false }, (row) => f.calls.push(row));
  await f.harness.submit("这个网页往下滑动一点");
  assert(!f.calls.some((row) => row?.[0] === "native-scroll"));
  assert(
    f.ui.some((row) => /No scroll was sent|没有发送滚动/.test(String(row[2]))),
    JSON.stringify(f.ui),
  );
});

test("supersession during target focus cancels the old local wheel", async (t) => {
  const f = desktop(t);
  f.harness.localScrollSetup({ cancelOnFocus: true }, (row) =>
    f.calls.push(row),
  );
  await f.harness.submit("这个网页往下滑动一点");
  assert(!f.calls.some((row) => row?.[0] === "native-scroll"));
  assert(
    !f.ui.some((row) => /Scroll sent|已在鼠标处发送/.test(String(row[2]))),
  );
});
test("screen-off pointer scrolling uses the external monitor's global DIP bounds, not the primary display", async (t) => {
  const f = desktop(t);
  const diagnostics = [];
  f.harness.recordDiagnostics(diagnostics);
  f.harness.localScrollSetup({}, (row) => f.calls.push(row));
  f.harness.scrollDisplay(
    { x: -850, y: 420 },
    { x: -1000, y: 20, width: 1000, height: 800 },
  );
  await f.harness.submit("这个网页往下滑动一点");
  const receipt = diagnostics.find((row) => row.scroll)?.scroll;
  assert(receipt, JSON.stringify({ calls: f.calls, ui: f.ui }));
  assert.deepEqual(JSON.parse(JSON.stringify(receipt.target)), [-850, 420]);
  assert.deepEqual(JSON.parse(JSON.stringify(receipt.normalized)), [150, 500]);
  assert.equal(f.calls.filter((row) => row?.[0] === "native-scroll").length, 1);
});
test("preview scroll never focuses or dispatches a native wheel", async (t) => {
  const f = desktop(t);
  f.harness.localScrollSetup({}, (row) => f.calls.push(row));
  f.harness.setPreview(true);
  await f.harness.submit("这个网页往下滑动一点");
  assert(!f.calls.some((row) => row?.[0] === "native-scroll"));
  assert(
    !f.ui.some((row) => /Scroll sent|已在鼠标处发送/.test(String(row[2]))),
  );
});

test("duck and interrupt affect only the old playback; the next meaningful action reply is spoken", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.setReplies(true);
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setSpeaking(true);
  const audio = f.harness.play({
    samples: new Float32Array(2400),
    sampleRate: 24000,
  });
  const stopped = assert.rejects(audio, { name: "AbortError" });
  const cb = f.harness.callbacks();
  cb.begin({ first: true });
  cb.caption("打开下一篇新闻");
  assert.equal(f.harness.playbackState().ducked, true);
  await cb.final("打开下一篇新闻", {});
  await stopped;
  assert.equal(f.harness.playbackState().ducked, false);
  assert.equal(f.harness.state().speakReplies, true);
  const client = f.harness.replyClient();
  t.after(() => client.close());
  const spoken = [];
  f.harness.replySpeech(
    () => {},
    (text) => spoken.push(text),
  );
  client.done("已打开所选文章，正文显示在右侧。", { kind: "result" });
  await tick();
  assert.deepEqual(spoken, ["已打开所选文章，正文显示在右侧。"]);
  assert.equal(f.harness.state().speakReplies, true);
  // A deliberate UI mute still wins; no model/output category may undo it.
  f.harness.setReplies(false);
  client.done("又打开了下一篇。", { kind: "result" });
  await tick();
  assert.equal(spoken.length, 1);
  assert.equal(f.harness.state().speakReplies, false);
});

test("late speech packets are diagnosed separately from user mute and brief acknowledgements", async (t) => {
  const f = desktop(t);
  await f.voice();
  const client = f.harness.replyClient();
  t.after(() => client.close());
  const rows = [],
    chunks = [];
  f.harness.recordDiagnostics(rows);
  f.harness.replySpeech(
    (text) => chunks.push(text),
    () => {},
  );
  const old = {},
    next = {};
  assert.equal(client.streamReply("旧回答", old), true);
  assert.equal(client.streamReply("并发回答", next), false);
  client.cancelReply(old);
  assert.equal(client.streamReply("迟到的数据", old), false);
  assert.equal(client.streamReply("新回答", next), true);
  client.finishReply("新的完整回答。", next);
  client.done("Done", { kind: "result" });
  assert.deepEqual(chunks, ["旧回答", "新回答", "新的完整回答。"]);
  assert(
    rows.some((r) => r.event === "narration" && r.reason === "reply-conflict"),
  );
  assert(
    rows.some((r) => r.event === "narration" && r.reason === "stale-reply"),
  );
  assert(
    rows.some((r) => r.event === "narration" && r.reason === "brief-result"),
  );
  assert.equal(f.harness.state().speakReplies, true);
});

test("system preview resolves duplicate voice names by native ID and passes that ID to playback", async (t) => {
  const f = desktop(t),
    spoken = [];
  const voices = [
    { name: "Same voice", identifier: "com.apple.voice.one", locale: "zh-CN" },
    { name: "Same voice", identifier: "com.apple.voice.two", locale: "zh-CN" },
  ];
  f.harness.stubSystemVoices((row) => spoken.push(row), voices);
  const sender = f.harness.sender();
  await f.handlers.get("previewVoice")(sender, { voice: voices[1].identifier });
  assert.equal(spoken[0].options.voice, voices[1].identifier);
  assert.match(spoken[0].text, /你好/);
  await f.handlers.get("previewVoice")(sender, { voice: voices[0].name });
  assert.equal(spoken[1].options.voice, voices[0].identifier);
});

test("owner pause takes priority even if a new question appeared after speech onset", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setReplies(true);
  f.harness.setSpeaking(true);
  const cb = f.harness.callbacks(),
    recognizer = f.harness.dictation();
  const records = [];
  f.harness.recordDiagnostics(records);
  cb.begin({ first: true });
  const waiting = f.harness.question({
    question: "选择哪一个？",
    options: ["A", "B"],
  });
  const rejected = assert.rejects(waiting, { name: "AbortError" });
  cb.caption("暂停");
  await cb.final("暂停", {});
  await rejected;
  assert.equal(f.harness.pendingQuestion(), null);
  assert.equal(f.harness.speaking(), false);
  assert.equal(f.harness.dictation(), recognizer);
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.state().speakReplies, true);
  assert(f.calls.includes("interrupt"));
  assert(!records.some((v) => v.reason === "question-changed"));
  cb.begin({ first: true });
  await cb.final("现在继续检查画面", {});
  assert(
    records.some(
      (v) => v.event === "voice-final" && v.text === "现在继续检查画面",
    ),
  );
});

test("a guest or unmatched voice cannot use pause to bypass a newly created question", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.setOwner({
    known: true,
    owner: false,
    score: 0.1,
    reason: "mismatch",
  });
  f.harness.setSpeaking(true);
  const cb = f.harness.callbacks();
  cb.begin({ first: true });
  const waiting = f.harness
    .question({ question: "选择哪一个？", options: ["A", "B"] })
    .catch(() => {});
  cb.caption("暂停");
  await cb.final("暂停", {});
  assert(f.harness.pendingQuestion());
  assert(f.harness.speaking());
  assert(!f.calls.includes("interrupt"));
  f.harness.cancelQuestion();
  await waiting;
});

test("question timeout retires only the card/audio and lets its caller recover with sensors intact", async (t) => {
  const f = desktop(t);
  await f.voice();
  f.harness.configureCallContext({ assist: false, camera: true });
  f.harness.setReplies(true);
  f.harness.setBusy(true);
  const goal = f.harness.questionGoal("尚未确认接收人的任务");
  const recognizer = f.harness.dictation(),
    call = f.harness.callSnapshot();
  const wait = f.harness.question({
    question: "发给哪一位？",
    options: ["A", "B"],
  });
  const rejected = assert.rejects(wait, { questionExpired: true });
  assert(f.harness.expireQuestion());
  await rejected;
  assert.equal(f.harness.pendingQuestion(), null);
  assert.equal(f.harness.dictation(), recognizer);
  assert.equal(f.harness.state().voice, true);
  assert.equal(f.harness.state().busy, true);
  assert.equal(f.harness.state().speakReplies, true);
  assert.deepEqual(f.harness.callSnapshot(), call);
  assert.equal(f.harness.currentGoal().id, goal.id);
  assert.equal(f.harness.currentGoal().status, "active");
  assert(!f.calls.includes("interrupt"));
  assert(!f.calls.some((v) => Array.isArray(v) && v[0] === "send"));
});

test("text-only reading and English translation reach reply speech; mute remains independent of ASR", async (t) => {
  const f = desktop(t);
  // Deliberately do not open the microphone.
  const client = f.harness.replyClient();
  t.after(() => client.close());
  const spoken = [];
  f.harness.replySpeech(
    () => {},
    (text) => spoken.push(text),
  );
  f.harness.setReplies(true);
  const article = "新闻正文第一句。第二句。";
  const translation = "See you tomorrow.";
  client.done(article, { kind: "answer" });
  await tick();
  client.done(translation, { kind: "answer" });
  await tick();
  assert.deepEqual(spoken, [article, translation]);
  f.harness.setReplies(false);
  client.done("Good evening.", { kind: "answer" });
  await tick();
  assert.deepEqual(spoken, [article, translation]);
  assert.equal(f.harness.state().speakReplies, false);
});

test("all main-process voice entrances share one cold recognizer start and terminal receipt", async (t) => {
  const ready = Promise.withResolvers();
  const f = desktop(t, { recognizerReady: ready.promise });
  const rows = [];
  f.harness.recordDiagnostics(rows);
  const a = f.voice(),
    b = f.voice();
  await tick();
  assert.equal(f.recognizerCount(), 1);
  ready.resolve({ onDevice: true });
  assert.deepEqual(await a, await b);
  assert.equal(
    rows.filter((r) => r.event === "voice-startup" && r.state === "ready")
      .length,
    1,
  );
});

test("unprotected playback retains raw microphone evidence but cannot admit unknown or guest voices", async (t) => {
  const f = desktop(t);
  await f.voice();
  const playing = f.harness.play({
    samples: new Float32Array(2400),
    sampleRate: 24000,
  });
  const id = f.harness.playbackState().id;
  f.harness.playbackReceipt({ id, state: "playing", echoControlled: false });
  const pcm = [];
  f.harness.dictation().cb.pcm = (samples) => pcm.push(samples[0]);
  const bytes = Buffer.alloc(960);
  bytes.writeInt16LE(1000);
  f.ipcMain.emit("audio", null, bytes);
  await f.harness.dictation().serial;
  assert(
    pcm[0] !== 0,
    "a fallback renderer must not erase the owner's voice evidence",
  );
  assert.equal(
    f.harness.micAllowed({ known: false, owner: true }).accept,
    false,
  );
  assert.equal(
    f.harness.micAllowed({ known: true, owner: false }).accept,
    false,
  );
  assert.equal(
    f.harness.micAllowed({ known: true, owner: true, score: 0.8 }).accept,
    true,
  );
  f.harness.playbackReceipt({ id, state: "ended" });
  await playing;
});

test("mirror preference changes display only without restarting a live microphone or camera scope", async (t) => {
  const f = desktop(t);
  await f.voice();
  await f.handlers.get("call")(f.harness.sender(), {
    active: true,
    camera: true,
  });
  const mic = f.harness.dictation(),
    before = f.harness.callSnapshot();
  const state = await f.handlers.get("call")(f.harness.sender(), {
    mirror: true,
  });
  assert.equal(state.mirror, true);
  assert.equal(f.harness.dictation(), mic);
  assert.equal(state.visualEpoch, before.visualEpoch);
  assert.equal(state.voice, true);
});

test("friends may greet in a call without an owner voice match; allowing chat does not allow guest control or interruption", async (t) => {
  const f = desktop(t);
  await f.voice();
  const state = await f.handlers.get("call")(f.harness.sender(), {
    active: true,
    camera: true,
  });
  assert.equal(state.others, true);
  const guest = {
    known: true,
    owner: false,
    score: 0.1,
    reason: "guest",
    speakerId: "guest-1",
    speakerName: "小王",
    seconds: 1.5,
  };
  f.harness.setOwner(guest);
  const cb = f.harness.callbacks();
  cb.begin({ first: true });
  await cb.final("你好，我是小王", {});
  assert(
    f.calls.some(
      (row) =>
        Array.isArray(row) && row[0] === "ask" && row[1] === "你好，我是小王",
    ),
  );
  assert.equal(f.fake.pilot.env.speaker.role, "guest");
  const asks = f.calls.filter(
    (row) => Array.isArray(row) && row[0] === "ask",
  ).length;
  f.harness.setSpeaking(true);
  cb.begin({ first: true });
  await cb.final("停一下", {});
  assert.equal(f.harness.speaking(), true);
  assert.equal(
    f.calls.filter((row) => Array.isArray(row) && row[0] === "ask").length,
    asks,
  );
  f.harness.setSpeaking(false);
  await f.handlers.get("call")(f.harness.sender(), { others: false });
  cb.begin({ first: true });
  await cb.final("你好", {});
  assert.equal(
    f.calls.filter((row) => Array.isArray(row) && row[0] === "ask").length,
    asks,
  );
});

test("a friend need not enroll a voiceprint to greet during an idle call; unknown identity remains guest", async (t) => {
  for (const verdict of [
    { known: false, owner: true, reason: "short", score: 0 },
    { known: true, owner: false, reason: "mismatch", score: 0.1 },
  ]) {
    const f = desktop(t);
    await f.voice();
    await f.handlers.get("call")(f.harness.sender(), {
      active: true,
      camera: true,
    });
    f.harness.setOwner(verdict);
    const cb = f.harness.callbacks();
    cb.begin({ first: true });
    await cb.final("你好，我是来做客的小王", {});
    assert(f.calls.some((row) => row?.[0] === "ask"));
    assert.equal(f.fake.pilot.env.speaker.role, "guest");
    assert.notEqual(f.fake.pilot.env.speaker.id, "owner");
    assert(!f.calls.some((row) => row === "interrupt"));
  }
});

test("a local marker round-trip remembers the measured target for the next short instruction, not just the planner route", async (t) => {
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    scaleFactor: 1,
  };
  const captured = hintCapture(display),
    contexts = [];
  const f = desktop(t, {
    capture: captured.Capture,
    locate: async (_route, _image, _target, options) => {
      contexts.push(options.context);
      return { label: "国际新闻标题", box: [180, 250, 240, 100] };
    },
  });
  f.harness.localMarkerSetup();
  f.harness.installMarks((row) => f.calls.push(row));
  await f.harness.submit("圈出国际新闻");
  await tick();
  const remembered = f.harness.markerConversation();
  assert.match(JSON.stringify(remembered), /国际新闻标题/);
  assert.equal(remembered.previousTurns[0].effectReceipt, true);
  await f.harness.submit("圈出刚刚那条新闻");
  await tick();
  assert.equal(contexts.length, 2);
  assert.match(JSON.stringify(contexts[1]), /国际新闻标题/);
  assert(
    !f.calls.some((c) => c[0] === "ask"),
    "shortcut did not need another planner request",
  );
});

test("missing desktop overlay cannot produce a successful marker receipt", async (t) => {
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    scaleFactor: 1,
  };
  const captured = hintCapture(display);
  const f = desktop(t, {
    capture: captured.Capture,
    locate: async () => ({ label: "新闻", box: [180, 250, 240, 100] }),
  });
  f.harness.localMarkerSetup();
  await f.harness.submit("圈出新闻");
  await tick();
  assert(!f.harness.markerConversation());
});

test("real command IPC retires a question for a new instruction, preserving input rather than inventing a choice", async (t) => {
  const f = desktop(t, { questionReview: async () => "instruction" });
  await f.voice();
  const goal = f.harness.questionGoal("整理新闻发给联系人");
  const wait = f.harness.question({
    question: "选择哪个联系人？",
    options: ["甲", "乙"],
  });
  const rejected = assert.rejects(wait, { name: "AbortError" });
  f.ipcMain.emit("command", f.harness.sender(), "先打开邮件，随后继续整理新闻");
  await tick();
  await rejected;
  assert.equal(f.harness.pendingQuestion(), null);
  assert(
    f.calls.some(
      (row) =>
        Array.isArray(row) &&
        row[0] === "ask" &&
        row[1] === "先打开邮件，随后继续整理新闻",
    ),
  );
  assert.equal(f.harness.currentGoal().id, goal.id);
  assert(
    f.harness
      .currentGoal()
      .notes.some((note) => note.includes("no choice or approval")),
  );
});
