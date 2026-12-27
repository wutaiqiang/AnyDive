// Optional, explicitly installed local engines. No sockets, credentials,
// downloads or cloud fallback. ASR and synthesis have separate processes.
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const ROOT = path.join(os.homedir(), ".anydive", "speech");
const isLocalAsr = (prefs) => ["sherpa", "sensevoice"].includes(prefs?.asr);
const isLocalTts = (prefs) => ["kokoro", "melo"].includes(prefs?.tts);
const speechErrorCodes = [
  "LOCAL_SPEECH_DEPENDENCY",
  "LOCAL_SPEECH_MODEL",
  "LOCAL_SPEECH_VOICE",
  "LOCAL_SPEECH_START",
  "LOCAL_SPEECH_PYTHON_MISSING",
  "LOCAL_SPEECH_PYTHON_PERMISSION",
  "LOCAL_SPEECH_PYTHON_FORMAT",
  "LOCAL_SPEECH_TIMEOUT",
  "LOCAL_SPEECH_PROTOCOL",
  "LOCAL_SPEECH_EXIT",
  "LOCAL_SPEECH_FAILED",
];
const spawnCodes = [
  "ENOENT",
  "ENOTDIR",
  "EACCES",
  "EPERM",
  "ENOEXEC",
  "EMFILE",
  "ENFILE",
  "ENOMEM",
  "EAGAIN",
];
function localSpeechPreferences(value = {}) {
  const location = (input, fallback) => {
    if (input === undefined || input === "") return fallback;
    if (
      typeof input !== "string" ||
      input.length > 4096 ||
      /[\p{Cc}]/u.test(input)
    )
      throw Error("Invalid local speech path.");
    const expanded = input.startsWith("~/")
      ? path.join(os.homedir(), input.slice(2))
      : input;
    if (!path.isAbsolute(expanded))
      throw Error("Local speech paths must be absolute.");
    return path.normalize(expanded);
  };
  const asr = isLocalAsr(value) ? value.asr : "existing";
  const tts = isLocalTts(value) ? value.tts : "system";
  const models = (saved, defaults) =>
    Object.fromEntries(
      Object.entries(defaults).map(([engine, name]) => [
        engine,
        location(saved?.[engine], path.join(ROOT, "models", name)),
      ]),
    );
  const asrModels = models(value.asrModels, {
    sherpa: "sherpa-onnx-streaming-paraformer-bilingual-zh-en",
    sensevoice: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17",
  });
  const ttsModels = models(value.ttsModels, {
    kokoro: "kokoro-int8-multi-lang-v1_1",
    melo: "vits-melo-tts-zh_en",
  });
  const voices = Object.fromEntries(
    ["kokoro", "melo"].map((engine) => [
      engine,
      typeof value.voices?.[engine] === "string" &&
      /^[a-z]{2}_[a-z0-9_]{1,40}$/u.test(value.voices[engine])
        ? value.voices[engine]
        : engine === "melo"
          ? "zf_melo"
          : "zf_001",
    ]),
  );
  const asrModel = location(value.asrModel, asrModels[asr] || asrModels.sherpa);
  const ttsModel = location(value.ttsModel, ttsModels[tts] || ttsModels.kokoro);
  const voice =
    typeof value.voice === "string" &&
    /^[a-z]{2}_[a-z0-9_]{1,40}$/u.test(value.voice)
      ? value.voice
      : voices[tts] || voices.kokoro;
  if (isLocalAsr({ asr })) asrModels[asr] = asrModel;
  if (isLocalTts({ tts })) {
    ttsModels[tts] = ttsModel;
    voices[tts] = voice;
  }
  return {
    asr,
    tts,
    python: location(value.python, path.join(ROOT, "venv", "bin", "python3")),
    asrModel,
    ttsModel,
    voice,
    asrModels,
    ttsModels,
    voices,
  };
}
function failure(code) {
  const messages = {
    LOCAL_SPEECH_DEPENDENCY:
      "Local speech runtime is missing. Install sherpa-onnx 2.0.4 in the selected Python environment.",
    LOCAL_SPEECH_MODEL:
      "Local speech model files are missing or incompatible. Check the selected model folder.",
    LOCAL_SPEECH_VOICE:
      "This voice is not present in the selected Kokoro model. Refresh the voice list.",
    LOCAL_SPEECH_START:
      "Could not start local speech. Check the Python executable and installation guide.",
    LOCAL_SPEECH_PYTHON_MISSING:
      "Local speech Python was not found. Run Installation once, or select Apple Speech and macOS system voices.",
    LOCAL_SPEECH_PYTHON_PERMISSION:
      "The selected Python is not executable. Check its permissions or choose another Python executable.",
    LOCAL_SPEECH_PYTHON_FORMAT:
      "The selected Python executable is incompatible. Choose a Python build for this computer.",
    LOCAL_SPEECH_TIMEOUT:
      "Local speech timed out. Retry voice input/output or select the existing engine in Settings.",
    LOCAL_SPEECH_PROTOCOL:
      "Local speech returned an invalid or oversized result.",
    LOCAL_SPEECH_EXIT:
      "Local speech worker exited. The next attempt will start a new worker.",
    LOCAL_SPEECH_FAILED:
      "Local speech inference failed. Check the runtime and model installation.",
  };
  const error = Error(messages[code] || messages.LOCAL_SPEECH_FAILED);
  error.code = Object.hasOwn(messages, code) ? code : "LOCAL_SPEECH_FAILED";
  return error;
}
function startFailure(error) {
  const code = error?.code;
  const result = failure(
    ["ENOENT", "ENOTDIR"].includes(code)
      ? "LOCAL_SPEECH_PYTHON_MISSING"
      : ["EACCES", "EPERM"].includes(code)
        ? "LOCAL_SPEECH_PYTHON_PERMISSION"
        : code === "ENOEXEC"
          ? "LOCAL_SPEECH_PYTHON_FORMAT"
          : "LOCAL_SPEECH_START",
  );
  if (spawnCodes.includes(code)) result.spawnCode = code;
  return result;
}
// Read-only installation check. Never execute Python, download, record audio
// or claim dependencies are ready just because their files exist.
function localSpeechInstallation(value, fs = require("node:fs")) {
  const prefs = localSpeechPreferences(value);
  let python = "ready";
  try {
    if (!fs.statSync(prefs.python).isFile()) python = "missing";
    else fs.accessSync(prefs.python, fs.constants.X_OK);
  } catch (error) {
    python = ["EACCES", "EPERM"].includes(error.code)
      ? "permission"
      : "missing";
  }
  const check = (root, files, directories = []) => {
    const missing = [];
    for (const name of [...files, ...directories]) {
      try {
        const stat = fs.statSync(path.join(root, name));
        if (!(directories.includes(name) ? stat.isDirectory() : stat.isFile()))
          missing.push(name);
      } catch {
        missing.push(name);
      }
    }
    return { present: missing.length === 0, missing };
  };
  return {
    python,
    asr:
      prefs.asr === "sherpa"
        ? check(prefs.asrModel, [
            "encoder.int8.onnx",
            "decoder.int8.onnx",
            "tokens.txt",
          ])
        : prefs.asr === "sensevoice"
          ? check(prefs.asrModel, ["model.int8.onnx", "tokens.txt"])
          : null,
    tts:
      prefs.tts === "kokoro"
        ? check(
            prefs.ttsModel,
            [
              "model.int8.onnx",
              "voices.bin",
              "tokens.txt",
              "lexicon-us-en.txt",
              "lexicon-zh.txt",
              "phone-zh.fst",
              "date-zh.fst",
              "number-zh.fst",
            ],
            ["dict", "espeak-ng-data"],
          )
        : prefs.tts === "melo"
          ? check(
              prefs.ttsModel,
              [
                "model.int8.onnx",
                "tokens.txt",
                "lexicon.txt",
                "date.fst",
                "number.fst",
                "phone.fst",
                "new_heteronym.fst",
              ],
              ["dict"],
            )
          : null,
  };
}
class SpeechWorker extends EventEmitter {
  constructor(
    mode,
    prefs,
    {
      spawn = require("node:child_process").spawn,
      timeout = 60000,
      report = () => {},
    } = {},
  ) {
    super();
    this.mode = mode;
    this.engine =
      mode === "asr"
        ? prefs.asr === "sensevoice"
          ? "sensevoice"
          : "sherpa"
        : prefs.tts === "melo"
          ? "melo"
          : "kokoro";
    this.report = (row, error) =>
      report({ ...row, localSpeechEngine: this.engine }, error);
    this.ready = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    this.ready.catch(() => {});
    this.timer = setTimeout(
      () => this.fail(failure("LOCAL_SPEECH_TIMEOUT")),
      timeout,
    );
    this.report({ state: "started", localSpeechMode: mode });
    try {
      this.child = spawn(
        prefs.python,
        [
          "-I",
          "-u",
          __dirname.includes("app.asar")
            ? path.join(process.resourcesPath, "local-speech", "worker.py")
            : path.join(__dirname, "local-speech-worker.py"),
          mode,
        ],
        {
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...Object.fromEntries(
              [
                "PATH",
                "HOME",
                "TMPDIR",
                "LANG",
                "LC_ALL",
                "SYSTEMROOT",
                "WINDIR",
              ]
                .filter((key) => typeof process.env[key] === "string")
                .map((key) => [key, process.env[key]]),
            ),
            PYTHONNOUSERSITE: "1",
            PYTHONUTF8: "1",
            OMP_NUM_THREADS: "2",
          },
        },
      );
    } catch (error) {
      queueMicrotask(() => this.fail(startFailure(error)));
      return;
    }
    this.child.once("error", (error) => this.fail(startFailure(error)));
    this.child.once("exit", (code, signal) => {
      const error = failure("LOCAL_SPEECH_EXIT");
      if (Number.isInteger(code)) error.exitCode = code;
      if (
        [
          "SIGTERM",
          "SIGKILL",
          "SIGABRT",
          "SIGSEGV",
          "SIGILL",
          "SIGBUS",
        ].includes(signal)
      )
        error.processSignal = signal;
      this.fail(error);
    });
    this.child.stdin.on("error", () => this.fail(failure("LOCAL_SPEECH_EXIT")));
    this.child.stdin.on("drain", () => {
      this.blocked = false;
      this.emit("writable");
    });
    this.child.stderr.on("data", () => {}); // Never log text, PCM, paths or library stderr.
    this.child.stdout.setEncoding("utf8");
    this.buffer = "";
    this.child.stdout.on("data", (data) => this.receive(data));
    this.send({
      type: "init",
      engine: this.engine,
      model: mode === "asr" ? prefs.asrModel : prefs.ttsModel,
    });
  }
  receive(data) {
    if (this.closed) return;
    this.buffer += data;
    if (this.buffer.length > 16 * 1024 * 1024)
      return this.fail(failure("LOCAL_SPEECH_PROTOCOL"));
    let end;
    while (!this.closed && (end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return this.fail(failure("LOCAL_SPEECH_PROTOCOL"));
      }
      if (!event || typeof event !== "object")
        return this.fail(failure("LOCAL_SPEECH_PROTOCOL"));
      if (event.type === "error") return this.fail(failure(event.code));
      if (event.type === "ready") {
        if (this.info) return this.fail(failure("LOCAL_SPEECH_PROTOCOL"));
        clearTimeout(this.timer);
        this.info = event;
        this.report({ state: "ready", localSpeechMode: this.mode });
        this.resolve(event);
      } else if (this.info) this.emit("message", event);
      else return this.fail(failure("LOCAL_SPEECH_PROTOCOL"));
    }
  }
  send(value) {
    if (this.closed) throw failure("LOCAL_SPEECH_EXIT");
    // write(false) has ACCEPTED this packet. Reject only a subsequent packet;
    // NativeDictation owns that queue and retries it after drain.
    this.blocked =
      !this.child.stdin.write(JSON.stringify(value) + "\n") || this.blocked;
  }
  fail(error) {
    if (this.closed) return;
    error.localSpeechMode = this.mode;
    this.report({ state: "failed", localSpeechMode: this.mode }, error);
    this.reject(error);
    this.emit("failure", error);
    this.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.reject(failure("LOCAL_SPEECH_EXIT"));
    this.child?.kill("SIGKILL");
    this.emit("closed");
  }
}
class LocalRecognizer {
  constructor(prefs, options) {
    this.source = "sherpa";
    this.worker = new SpeechWorker(
      "asr",
      localSpeechPreferences(prefs),
      options,
    );
    this.ready = this.worker.ready;
    this.timeoutMessage = "Local recognition timed out. Restart voice input.";
    this.worker.on("message", (e) => {
      if (e.id !== this.active) return;
      if (
        !["partial", "final"].includes(e.type) ||
        typeof e.text !== "string" ||
        e.text.length > 16000
      )
        return this.worker.fail(failure("LOCAL_SPEECH_PROTOCOL"));
      this.onEvent?.(e);
    });
    this.worker.on("writable", () => this.onWritable?.());
    this.worker.on("failure", (error) =>
      this.onEvent?.({ type: "error", message: error.message }),
    );
  }
  begin(id) {
    this.active = id;
    this.worker.send({ type: "begin", id });
  }
  audio(id, pcm) {
    if (id !== this.active || this.worker.blocked) return false;
    this.worker.send({ type: "audio", id, pcm: pcm.toString("base64") });
    return true;
  }
  end(id) {
    this.worker.send({ type: "end", id });
  }
  cancel() {
    this.active = null;
    if (!this.worker.closed) this.worker.send({ type: "cancel" });
  }
  close() {
    this.active = null;
    this.worker.close();
  }
}
class LocalSpeech {
  constructor(preferences, options) {
    this.preferences = preferences;
    this.options = options;
  }
  recognizer(prefs = this.preferences()) {
    return new LocalRecognizer(prefs, this.options);
  }
  idleAfter(worker) {
    if (this.worker !== worker || worker.closed) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (!this.pending && this.worker === worker) worker.close();
    }, 300000);
    this.idle.unref?.();
  }
  async tts(prefs = this.preferences(), signal) {
    signal?.throwIfAborted();
    const normalized = localSpeechPreferences(prefs);
    const key = JSON.stringify([
      normalized.python,
      normalized.tts,
      normalized.ttsModel,
    ]);
    if (!this.worker || this.worker.closed || this.key !== key) {
      this.worker?.close();
      this.key = key;
      this.worker = new SpeechWorker("tts", normalized, this.options);
      this.worker.on("failure", () => {});
      const loaded = this.worker;
      void loaded.ready.then(() => this.idleAfter(loaded)).catch(() => {});
    }
    const worker = this.worker;
    // Readiness belongs to the engine, not a turn. A cancelled listener must
    // not kill shared model loading or another settings/warm-up caller.
    await waitForSpeech(worker.ready, signal);
    signal?.throwIfAborted();
    if (worker.closed || worker !== this.worker)
      throw failure("LOCAL_SPEECH_EXIT");
    this.idleAfter(worker);
    return worker;
  }
  async voices(prefs, signal) {
    const worker = await this.tts(prefs, signal);
    const voices = worker.info.voices;
    if (
      !Array.isArray(voices) ||
      !voices.length ||
      voices.length > 200 ||
      voices.some(
        (v) =>
          !v ||
          typeof v !== "object" ||
          !/^[a-z]{2}_[a-z0-9_]{1,40}$/u.test(v.name) ||
          !/^(?:zh-CN|en-US|en-GB)$/u.test(v.locale),
      )
    )
      throw failure("LOCAL_SPEECH_PROTOCOL");
    return voices;
  }
  async synthesize(text, rate, signal, voice, prefs = this.preferences()) {
    signal.throwIfAborted();
    let worker = await this.tts(prefs, signal);
    if (this.pending?.cancelled) {
      // Python inference cannot be interrupted without unloading the model.
      // Give the cancelled short chunk a bounded drain window; its PCM is
      // discarded, and the next turn never overlaps it or replays it.
      await waitForSpeech(this.pending.drained, signal);
      if (this.worker !== worker) throw failure("LOCAL_SPEECH_EXIT");
      if (worker.closed) worker = await this.tts(prefs, signal);
    }
    signal.throwIfAborted();
    if (this.pending) throw Error("Local synthesis is already running.");
    const id = (this.sequence = (this.sequence || 0) + 1);
    let drained;
    const job = {
      id,
      cancelled: false,
      drained: new Promise((resolve) => {
        drained = resolve;
      }),
    };
    return new Promise((resolve, reject) => {
      let timer, drainTimer;
      const finish = (error, audio) => {
        if (this.pending !== job) return;
        this.pending = null;
        clearTimeout(timer);
        clearTimeout(drainTimer);
        signal.removeEventListener("abort", abort);
        worker.off("message", receive);
        worker.off("failure", fail);
        worker.off("closed", closed);
        drained();
        this.idleAfter(worker);
        if (!job.cancelled) {
          if (error) reject(error);
          else resolve(audio);
        }
      };
      const fail = (error) => finish(error);
      const closed = () => finish(failure("LOCAL_SPEECH_EXIT"));
      const abort = () => {
        if (job.cancelled) return;
        job.cancelled = true;
        reject(signal.reason);
        drainTimer = setTimeout(() => {
          worker.report({
            state: "timeout",
            localSpeechMode: "tts",
            audioPhase: "synthesis",
          });
          worker.close();
        }, this.options?.drainTimeout ?? 1500);
        worker.report({
          state: "waiting",
          localSpeechMode: "tts",
          audioPhase: "synthesis",
        });
      };
      const receive = (event) => {
        if (event.id !== id) return;
        try {
          if (
            event.type !== "audio" ||
            !Number.isInteger(event.sampleRate) ||
            event.sampleRate < 8000 ||
            event.sampleRate > 48000 ||
            typeof event.pcm !== "string" ||
            !/^[A-Za-z0-9+/]+={0,2}$/u.test(event.pcm)
          )
            throw failure("LOCAL_SPEECH_PROTOCOL");
          const bytes = Buffer.from(event.pcm, "base64");
          if (
            !bytes.length ||
            bytes.length % 4 ||
            bytes.length > event.sampleRate * 4 * 90
          )
            throw failure("LOCAL_SPEECH_PROTOCOL");
          const samples = new Float32Array(bytes.length / 4);
          for (let i = 0; i < samples.length; i++) {
            samples[i] = bytes.readFloatLE(i * 4);
            if (!Number.isFinite(samples[i]) || Math.abs(samples[i]) > 1.1)
              throw failure("LOCAL_SPEECH_PROTOCOL");
          }
          finish(null, { samples, sampleRate: event.sampleRate });
        } catch (error) {
          finish(error);
          worker.close();
        }
      };
      this.pending = job;
      timer = setTimeout(() => {
        finish(failure("LOCAL_SPEECH_TIMEOUT"));
        worker.close();
      }, this.options?.synthesisTimeout ?? 45000);
      worker.on("message", receive);
      worker.on("failure", fail);
      worker.on("closed", closed);
      signal.addEventListener("abort", abort, { once: true });
      try {
        worker.send({ type: "synthesize", id, text, rate, voice });
      } catch (error) {
        finish(error);
      }
    });
  }
  close() {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = null;
    worker?.close();
  }
}

async function waitForSpeech(pending, signal) {
  signal?.throwIfAborted();
  if (!signal) return pending;
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const result = await Promise.race([pending, cancelled]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
module.exports = {
  isLocalAsr,
  isLocalTts,
  localSpeechPreferences,
  localSpeechInstallation,
  speechErrorCodes,
  spawnCodes,
  SpeechWorker,
  LocalRecognizer,
  LocalSpeech,
};
