const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: tick } = require("node:timers/promises");
const {
  SpeechWorker,
  LocalSpeech,
  LocalRecognizer,
  localSpeechPreferences,
} = require("../app/local-speech");
const { Narrator } = require("../app/narrator");
function fixture({ ready = true, autoAudio = false } = {}) {
  const children = [];
  const voices = [
    { name: "zf_001", locale: "zh-CN" },
    { name: "af_maple", locale: "en-US" },
  ];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    Object.assign(child, {
      file,
      args,
      options,
      writes: [],
      stdin: new EventEmitter(),
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    child.stdout.setEncoding = () => {};
    child.push = (v) => child.stdout.emit("data", JSON.stringify(v) + "\n");
    child.kill = () => {
      child.killed = true;
      queueMicrotask(() => child.emit("exit", -1));
    };
    child.stdin.write = (v) => {
      const packet = JSON.parse(v);
      child.writes.push(packet);
      if (packet.type === "init" && ready)
        queueMicrotask(() => child.push({ type: "ready", voices }));
      if (packet.type === "synthesize" && autoAudio)
        queueMicrotask(() => child.push(audio(packet.id)));
      return !child.backpressure;
    };
    children.push(child);
    return child;
  };
  return { children, spawn, voices };
}
function audio(id) {
  const bytes = Buffer.alloc(8);
  bytes.writeFloatLE(0.25);
  return {
    type: "audio",
    id,
    sampleRate: 24000,
    pcm: bytes.toString("base64"),
  };
}

test("local preferences are independent, explicit and contain no provider or key", () => {
  const p = localSpeechPreferences({
    asr: "sherpa",
    tts: "kokoro",
    python: "~/speech/python3",
    voice: "zf_017",
    key: "NEVER_SAVE",
  });
  assert.equal(p.voice, "zf_017");
  assert.equal(p.asr, "sherpa");
  assert.ok(p.python.startsWith("/"));
  assert.doesNotMatch(JSON.stringify(p), /NEVER_SAVE/);
  assert.equal(localSpeechPreferences().asr, "existing");
  assert.equal(localSpeechPreferences().tts, "system");
  assert.throws(
    () => localSpeechPreferences({ python: "python3; touch /tmp/bad" }),
    /absolute/,
  );
  assert.throws(
    () => localSpeechPreferences({ ttsModel: "/tmp/x\nINJECT" }),
    /Invalid/,
  );
});

test("comparison engines keep separate model paths/voices and identify their worker", async (t) => {
  const prefs = localSpeechPreferences({
    asr: "sensevoice",
    tts: "melo",
    asrModels: { sherpa: "/custom/paraformer" },
    ttsModels: { kokoro: "/custom/kokoro" },
    voices: { kokoro: "zf_017" },
  });
  assert.match(prefs.asrModel, /sense-voice/);
  assert.match(prefs.ttsModel, /vits-melo/);
  assert.equal(prefs.voice, "zf_melo");
  assert.equal(prefs.asrModels.sherpa, "/custom/paraformer");
  assert.equal(prefs.ttsModels.kokoro, "/custom/kokoro");
  assert.equal(prefs.voices.kokoro, "zf_017");
  const f = fixture();
  const recognizer = new LocalRecognizer(prefs, f);
  t.after(() => recognizer.close());
  await recognizer.ready;
  assert.equal(f.children[0].writes[0].engine, "sensevoice");
  const speech = new LocalSpeech(() => prefs, f);
  t.after(() => speech.close());
  await speech.voices(prefs);
  assert.equal(f.children[1].writes[0].engine, "melo");
});

test("changing a local TTS engine replaces its worker even if a folder is reused", async (t) => {
  const f = fixture();
  const prefs = { tts: "kokoro", ttsModel: "/same/folder" };
  const speech = new LocalSpeech(() => prefs, f);
  t.after(() => speech.close());
  await speech.voices(prefs);
  prefs.tts = "melo";
  await speech.voices(prefs);
  assert.equal(f.children.length, 2);
  assert.equal(f.children[0].killed, true);
  assert.equal(f.children[1].writes[0].engine, "melo");
});
test("stdio ASR sends 24k PCM unchanged, publishes snapshots, ignores cancelled utterances and handles backpressure without duplication", async (t) => {
  const f = fixture();
  const asr = new LocalRecognizer({}, f);
  t.after(() => asr.close());
  await asr.ready;
  const events = [];
  asr.onEvent = (e) => events.push(e);
  const child = f.children[0];
  assert.equal(child.options.shell, false);
  assert.equal(child.args[0], "-I");
  asr.begin(1);
  child.backpressure = true;
  assert.equal(asr.audio(1, Buffer.alloc(960)), true); // accepted despite write(false)
  assert.equal(asr.audio(1, Buffer.alloc(960)), false);
  child.backpressure = false;
  child.stdin.emit("drain");
  assert.equal(asr.audio(1, Buffer.alloc(960)), true);
  child.push({ type: "partial", id: 1, text: "打开" });
  child.push({ type: "partial", id: 1, text: "打开 Safari" });
  asr.cancel();
  child.push({ type: "final", id: 1, text: "旧指令" });
  asr.begin(2);
  asr.end(2);
  child.push({ type: "final", id: 2, text: "现在停一下" });
  assert.deepEqual(
    events.map((e) => e.text),
    ["打开", "打开 Safari", "现在停一下"],
  );
  assert.equal(child.writes.filter((p) => p.type === "audio").length, 2);
});
test("missing executable, malformed protocol and oversized stdout fail closed", async (t) => {
  for (const problem of ["exit", "json", "large"]) {
    const f = fixture({ ready: false });
    const worker = new SpeechWorker("asr", localSpeechPreferences(), f);
    t.after(() => worker.close());
    if (problem === "exit") f.children[0].emit("error", Error("PRIVATE_PATH"));
    else
      f.children[0].stdout.emit(
        "data",
        problem === "json" ? "{bad\n" : "x".repeat(16 * 1024 * 1024 + 1),
      );
    await assert.rejects(
      worker.ready,
      (error) =>
        /^LOCAL_SPEECH_/.test(error.code) &&
        !error.message.includes("PRIVATE_PATH"),
    );
    assert.ok(f.children[0].killed);
  }
});
test("interruption drops old PCM but retains the loaded TTS worker; ASR stays independent", async (t) => {
  const f = fixture();
  const service = new LocalSpeech(() => ({}), f);
  const asr = service.recognizer();
  t.after(() => {
    asr.close();
    service.close();
  });
  await asr.ready;
  const ac = new AbortController();
  const pending = service.synthesize("你好", 1, ac.signal, "zf_001");
  await tick();
  const stale = f.children[1];
  ac.abort();
  await assert.rejects(pending, /abort/i);
  assert.ok(!stale.killed);
  assert.ok(!f.children[0].killed);
  const next = service.synthesize(
    "下一轮",
    1,
    new AbortController().signal,
    "zf_001",
  );
  await tick();
  assert.equal(f.children.length, 2);
  assert.equal(
    stale.writes.filter((v) => v.type === "synthesize").length,
    1,
    "new inference waits for the old job to drain",
  );
  stale.push(audio(1));
  await tick();
  assert.equal(stale.writes.at(-1).text, "下一轮");
  stale.push(audio(1)); // A duplicate late packet cannot finish the new job.
  stale.push(audio(2));
  assert.equal((await next).samples[0], 0.25);
  assert.ok(!stale.killed);
});

test("cancelling a cold listener does not cancel shared readiness or the next turn", async (t) => {
  const cold = fixture({ ready: false });
  const other = new LocalSpeech(() => ({}), cold);
  t.after(() => other.close());
  const ctrl = new AbortController();
  const wait = other.voices({}, ctrl.signal);
  const shared = other.voices({});
  ctrl.abort();
  await assert.rejects(wait, /abort/i);
  assert.ok(!cold.children[0].killed);
  cold.children[0].push({ type: "ready", voices: cold.voices });
  assert.deepEqual(await shared, cold.voices);
  assert.equal(cold.children.length, 1);
});
test("invalid PCM is rejected; request ids cannot finish a different synthesis", async (t) => {
  const f = fixture();
  const service = new LocalSpeech(() => ({}), f);
  t.after(() => service.close());
  const pending = service.synthesize(
    "你好",
    1,
    new AbortController().signal,
    "zf_001",
  );
  await tick();
  f.children[0].push(audio(123));
  const value = audio(1);
  value.pcm = "AAAA";
  f.children[0].push(value);
  await assert.rejects(pending, { code: "LOCAL_SPEECH_PROTOCOL" });
  assert.ok(f.children[0].killed);
});
test("Narrator preserves streaming playback and retries after stop with local synthesis, never calls system say", async (t) => {
  const f = fixture({ autoAudio: true });
  const service = new LocalSpeech(() => ({}), f);
  t.after(() => service.close());
  const played = [];
  const narrator = new Narrator(
    () => {
      throw Error("system invoked");
    },
    "darwin",
    async (a) => {
      played.push(a);
    },
  );
  narrator.enginePreference = () => ({
    voice: "zf_001",
    voices: (signal) => service.voices({}, signal),
    synthesize: (text, rate, signal, _spawn, voice) =>
      service.synthesize(text, rate, signal, voice.name),
  });
  const stream = narrator.sayStream(1);
  stream.push("你好。这是第一轮。第二句话接着讲。");
  await stream.end();
  assert.ok(played.length >= 2);
  const old = narrator.sayStream(1);
  old.push("旧一轮回复。");
  old.cancel();
  await old.end();
  await narrator.say("下一轮恢复朗读。", 1);
  assert.equal(narrator.speaking, false);
  assert.ok(
    f.children
      .flatMap((c) => c.writes)
      .some((w) => w.text === "下一轮恢复朗读。"),
  );
});
test("local voice has no cloud credential account even when an old gateway route is saved", () => {
  const accounts = require("../app/pilot/accounts");
  assert.equal(
    accounts.currentVoice({
      deepseekRealtime: true,
      deepseekSpeechModel: "gpt-realtime",
      customPilotVoice: { base: "https://example.com/v1", model: "voice" },
      localSpeech: { asr: "sherpa" },
    }),
    null,
  );
});

test("spawn failures preserve safe OS codes without leaking executable paths", async (t) => {
  for (const [code, expected] of [
    ["ENOENT", "LOCAL_SPEECH_PYTHON_MISSING"],
    ["EACCES", "LOCAL_SPEECH_PYTHON_PERMISSION"],
    ["ENOEXEC", "LOCAL_SPEECH_PYTHON_FORMAT"],
    ["PRIVATE_PATH", "LOCAL_SPEECH_START"],
  ]) {
    const f = fixture({ ready: false });
    const events = [];
    const worker = new SpeechWorker("asr", localSpeechPreferences(), {
      ...f,
      report: (v, e) =>
        events.push({ v, code: e?.code, spawnCode: e?.spawnCode }),
    });
    t.after(() => worker.close());
    f.children[0].emit(
      "error",
      Object.assign(Error("PRIVATE_PATH PRIVATE_KEY"), { code }),
    );
    await assert.rejects(
      worker.ready,
      (e) => e.code === expected && !JSON.stringify(e).includes("PRIVATE"),
    );
    assert.equal(events.at(-1).code, expected);
    assert.equal(
      events.at(-1).spawnCode,
      code === "PRIVATE_PATH" ? undefined : code,
    );
  }
});
test("synchronous spawn errors clean up without leaving a timer or child", async () => {
  const worker = new SpeechWorker("tts", localSpeechPreferences(), {
    spawn() {
      throw Object.assign(Error("PRIVATE"), { code: "EACCES" });
    },
  });
  await assert.rejects(worker.ready, {
    code: "LOCAL_SPEECH_PYTHON_PERMISSION",
  });
  assert.equal(worker.closed, true);
});
test("real missing Python executable reports installation, not a generic inference failure", async () => {
  const worker = new SpeechWorker(
    "asr",
    localSpeechPreferences({
      python: "/nonexistent-anydive-test-environment/python3",
    }),
  );
  await assert.rejects(
    worker.ready,
    (e) => e.code === "LOCAL_SPEECH_PYTHON_MISSING" && e.spawnCode === "ENOENT",
  );
  assert.equal(worker.closed, true);
});
test("read-only installation checks distinguish Python permissions and missing model assets", () => {
  const { localSpeechInstallation } = require("../app/local-speech");
  const absent = localSpeechInstallation({
    asr: "sherpa",
    tts: "kokoro",
    python: "/missing/Python",
    asrModel: "/missing/asr",
    ttsModel: "/missing/tts",
  });
  assert.equal(absent.python, "missing");
  assert.equal(absent.asr.present, false);
  assert.equal(absent.tts.present, false);
  assert.doesNotMatch(JSON.stringify(absent), /\/missing/);
  const denied = localSpeechInstallation(
    {},
    {
      constants: { X_OK: 1 },
      statSync: () => ({ isFile: () => true }),
      accessSync() {
        throw Object.assign(Error("PRIVATE"), { code: "EACCES" });
      },
    },
  );
  assert.equal(denied.python, "permission");
  assert.equal(denied.asr, null);
});

test("runtime exit reports the mode and safe exit cause exactly once; deliberate stop is not a failure", async (t) => {
  const f = fixture();
  const reports = [];
  const service = new LocalSpeech(() => ({}), {
    ...f,
    report: (value, error) => reports.push({ ...value, error }),
  });
  t.after(() => service.close());
  await service.voices();
  const pending = service.synthesize(
    "测试",
    1,
    new AbortController().signal,
    "zf_001",
  );
  await tick();
  f.children[0].emit("exit", 2, "SIGABRT");
  await assert.rejects(pending, {
    code: "LOCAL_SPEECH_EXIT",
    localSpeechMode: "tts",
    exitCode: 2,
    processSignal: "SIGABRT",
  });
  await service.voices();
  service.close();
  await tick();
  assert.equal(reports.filter((value) => value.state === "failed").length, 1);
  assert.equal(reports.filter((value) => value.state === "ready").length, 2);
});

test("a queued turn can cancel while old inference drains; it never reaches Python", async (t) => {
  const f = fixture();
  const service = new LocalSpeech(() => ({}), f);
  t.after(() => service.close());
  const old = new AbortController();
  const first = service.synthesize("旧回复", 1, old.signal, "zf_001");
  await tick();
  old.abort();
  await assert.rejects(first, { name: "AbortError" });
  const controller = new AbortController();
  const waiting = service.synthesize(
    "已过期的新回复",
    1,
    controller.signal,
    "zf_001",
  );
  await tick();
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  const next = service.synthesize(
    "保留的最新回复",
    1,
    new AbortController().signal,
    "zf_001",
  );
  await tick();
  const child = f.children[0];
  assert.equal(child.writes.filter((v) => v.type === "synthesize").length, 1);
  child.push(audio(1));
  await tick();
  assert.equal(child.writes.at(-1).text, "保留的最新回复");
  child.push(audio(2));
  await next;
  assert(!child.writes.some((v) => v.text === "已过期的新回复"));
  assert.equal(f.children.length, 1);
});

test("hung cancelled inference has a bounded drain then reloads only TTS", async (t) => {
  const f = fixture();
  const service = new LocalSpeech(() => ({}), { ...f, drainTimeout: 10 });
  const asr = service.recognizer();
  t.after(() => {
    service.close();
    asr.close();
  });
  await asr.ready;
  const controller = new AbortController();
  const first = service.synthesize("旧回复", 1, controller.signal, "zf_001");
  await tick();
  controller.abort();
  await assert.rejects(first, { name: "AbortError" });
  const closed = new Promise((resolve) => f.children[1].once("exit", resolve));
  const next = service.synthesize(
    "新回复",
    1,
    new AbortController().signal,
    "zf_001",
  );
  await closed;
  await tick();
  assert.equal(f.children.length, 3);
  assert(!f.children[0].killed);
  f.children[1].push(audio(1));
  f.children[2].push(audio(2));
  assert.equal((await next).samples[0], 0.25);
});

test("shutdown or model change cannot resurrect a cancelled queued request", async (t) => {
  for (const replacement of [false, true]) {
    const f = fixture();
    const service = new LocalSpeech(() => ({}), f);
    t.after(() => service.close());
    const controller = new AbortController();
    const first = service.synthesize("旧回复", 1, controller.signal, "zf_001");
    await tick();
    controller.abort();
    await assert.rejects(first, { name: "AbortError" });
    const next = service.synthesize(
      "不该复活",
      1,
      new AbortController().signal,
      "zf_001",
    );
    const rejected = assert.rejects(next, { code: "LOCAL_SPEECH_EXIT" });
    await tick();
    if (replacement) await service.voices({ ttsModel: "/another/model" });
    else service.close();
    await rejected;
    assert.equal(f.children.length, replacement ? 2 : 1);
    assert(
      f.children.every(
        (child) => !child.writes.some((v) => v.text === "不该复活"),
      ),
    );
  }
});

test("synthesis failure still closes the worker and releases the occupied slot", async (t) => {
  const f = fixture();
  const service = new LocalSpeech(() => ({}), { ...f, synthesisTimeout: 10 });
  t.after(() => service.close());
  await assert.rejects(
    service.synthesize("会超时", 1, new AbortController().signal, "zf_001"),
    { code: "LOCAL_SPEECH_TIMEOUT" },
  );
  assert(f.children[0].killed);
  assert.equal(service.pending, null);
  const next = service.synthesize(
    "重新可用",
    1,
    new AbortController().signal,
    "zf_001",
  );
  await tick();
  f.children[1].push(audio(2));
  await next;
});
