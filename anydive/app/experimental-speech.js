// Opt-in local engines. Inference does not install/download or open a shell,
// credentials or network listener. Explicit installation is a separate module.
// Each ASR lane owns a separate process/cache; only PCM/text crosses
// the pipe. Speaker admission and task authority stay in the existing Harness.
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { cleanASR } = require("./local-asr-diagnostics");
const runtime = require("./runtime-diagnostics");
let localWorkerSequence = 0;
const errors = {
  config:
    "Choose existing local Python, model and voice files. See the experimental speech guide.",
  dependency:
    "Local speech dependencies are missing. Install them in the selected Python environment.",
  model:
    "The local speech model could not load. Check the model directory and installation guide.",
  inference:
    "Local speech inference failed. Switch back to system speech or check the installation.",
  protocol:
    "Local speech returned invalid data. The current utterance was discarded.",
  timeout:
    "Local speech timed out. The current utterance was discarded; try the system engine.",
  start: "Could not start local speech. Check the selected Python executable.",
};
function preferences(value = {}) {
  const text = (key, limit = 2048) =>
    typeof value?.[key] === "string" ? value[key].trim().slice(0, limit) : "";
  return {
    asr: ["funasr", "qwen3-asr"].includes(value?.asr) ? value.asr : "apple",
    tts: value?.tts === "cosyvoice" ? "cosyvoice" : "system",
    asrPython: text("asrPython") || "python3",
    ttsPython: text("ttsPython") || "python3",
    asrModel: text("asrModel"),
    ttsModel: text("ttsModel"),
    cosyRepo: text("cosyRepo"),
    promptWav: text("promptWav"),
    promptText: text("promptText", 500),
    voiceConsent: value?.voiceConsent === true,
  };
}
function failure(code) {
  return Object.assign(Error(errors[code] || errors.inference), {
    code: "LOCAL_SPEECH_" + code.toUpperCase(),
  });
}
function validate(value, mode) {
  const p = preferences(value);
  const exe = mode === "asr" ? p.asrPython : p.ttsPython;
  if (
    !(path.isAbsolute(exe) || /^python(?:3(?:\.\d+)?)?$/.test(exe)) ||
    /[\r\n\0]/.test(exe)
  )
    throw failure("config");
  const exists = (file, dir) => {
    if (!path.isAbsolute(file) || /[\r\n\0]/.test(file)) return false;
    try {
      return dir ? fs.statSync(file).isDirectory() : fs.statSync(file).isFile();
    } catch {
      return false;
    }
  };
  if (path.isAbsolute(exe) && !exists(exe, false)) throw failure("config");
  if (
    mode === "asr"
      ? !exists(p.asrModel, true)
      : !exists(p.ttsModel, true) ||
        !exists(p.cosyRepo, true) ||
        !exists(p.promptWav, false) ||
        !p.promptText ||
        !p.voiceConsent
  )
    throw failure("config");
  return p;
}
class Worker {
  constructor(settings, mode, options = {}) {
    this.mode = mode;
    this.onProgress = options.onProgress;
    this.buffer = "";
    this.closed = false;
    this.ready = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    this.ready.catch(() => {});
    const p = options.skipValidation
      ? preferences(settings)
      : validate(settings, mode);
    const script = path
      .join(__dirname, "speech-worker.py")
      .replace("app.asar" + path.sep, "app.asar.unpacked" + path.sep);
    this.child = (options.spawn || spawn)(
      mode === "asr" ? p.asrPython : p.ttsPython,
      ["-u", script, mode],
      {
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          PYTHONUNBUFFERED: "1",
          HF_HUB_OFFLINE: "1",
          TRANSFORMERS_OFFLINE: "1",
          CUDA_VISIBLE_DEVICES: "",
          OMP_NUM_THREADS: "2",
        },
      },
    );
    // Do not log third-party stderr: it may contain local paths/transcripts.
    this.child.stderr?.resume();
    this.child.once("error", () => this.fail("start"));
    this.child.once("exit", () => {
      if (!this.closed) this.fail("inference");
    });
    this.child.stdin.on("error", () => this.fail("start"));
    this.child.stdout.on("data", (data) => this.read(data));
    this.timer = setTimeout(
      () => this.fail("timeout"),
      options.startTimeout ?? 90000,
    );
    this.send({
      op: "init",
      settings: p,
      ...(mode === "asr" && {
        diagnostics: options.diagnostics === true || runtime.enabled(),
      }),
    });
  }
  send(value) {
    if (this.closed) throw failure("start");
    this.child.stdin.write(JSON.stringify(value) + "\n");
  }
  read(bytes) {
    if (this.closed) return;
    this.buffer += bytes.toString("utf8");
    if (this.buffer.length > 512 * 1024) return this.fail("protocol");
    let at;
    while ((at = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        return this.fail("protocol");
      }
      if (!value || typeof value !== "object" || Array.isArray(value))
        return this.fail("protocol");
      if (value.type === "progress" && this.mode === "asr") {
        // Optional telemetry may arrive before ready. A broken logger must
        // never close a recognizer or create a transcript/action.
        try {
          this.onProgress?.(value);
        } catch {}
      } else if (value.type === "ready" && !this.loaded) {
        if (![16000, 22050, 24000, 44100, 48000].includes(value.sampleRate))
          return this.fail("protocol");
        clearTimeout(this.timer);
        this.loaded = true;
        this.info = value;
        this.resolve(value);
      } else if (value.type === "error")
        return this.fail(
          Object.hasOwn(errors, value.code) ? value.code : "inference",
        );
      else if (this.loaded) {
        try {
          this.onEvent?.(value);
        } catch {
          return this.fail("protocol");
        }
      } else return this.fail("protocol");
    }
  }
  fail(code) {
    if (this.closed || this.failing) return;
    this.failing = true;
    const error = failure(code);
    this.reject(error);
    try {
      this.onError?.(error);
    } catch {
    } finally {
      this.close();
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.reject(new DOMException("Local speech closed", "AbortError"));
    this.child.stdin.destroy();
    this.child.kill();
    // Ensure noncooperative model work cannot survive app/engine shutdown.
    const child = this.child;
    const kill = setTimeout(() => {
      if (child.exitCode === null && child.signalCode == null)
        child.kill("SIGKILL");
    }, 1500);
    kill.unref?.();
    child.once("exit", () => clearTimeout(kill));
  }
}
class LocalASRSpeech {
  constructor(settings, options = {}) {
    this.source = preferences(settings).asr;
    if (!["funasr", "qwen3-asr"].includes(this.source)) throw failure("config");
    this.generation = 0;
    this.sequence = 0;
    this.workerId = ++localWorkerSequence;
    this.lane = options.lane || "microphone";
    this.trace = {};
    this.metadata = {};
    this.pending = new Map();
    this.sentAudioMs = this.maxCreditWaitMs = 0;
    this.noteProgress({ phase: "spawn", state: "started" });
    this.worker = new Worker(settings, "asr", {
      ...options,
      onProgress: (value) => {
        if (this.closed) return;
        if (value.id !== undefined) {
          if (value.generation !== this.generation || value.id !== this.id)
            return;
        } else if (this.worker?.loaded) return;
        const progress = cleanASR(value);
        if (!progress?.phase || !progress.state) return;
        if (progress.phase === "end-received") this.report(progress);
        else this.noteProgress(progress);
      },
    });
    this.ready = this.worker.ready.then(() => ({
      onDevice: true,
      locale: this.source === "qwen3-asr" ? "auto" : "zh-CN",
      source: this.source,
    }));
    this.ready.catch(() => {});
    this.worker.onError = (error) => {
      this.report({ phase: "error", state: "failed" }, error.code);
      this.closed = true;
      this.onEvent?.({ type: "error", message: error.message });
    };
    this.worker.onEvent = (value) => {
      if (value.generation !== this.generation || value.id !== this.id) return;
      if (value.type === "accepted") {
        const sent = this.pending.get(value.sequence);
        if (!this.pending.delete(value.sequence)) throw failure("protocol");
        this.maxCreditWaitMs = Math.max(
          this.maxCreditWaitMs,
          performance.now() - sent,
        );
        this.onWritable?.();
      } else if (
        ["partial", "final"].includes(value.type) &&
        typeof value.text === "string" &&
        value.text.length <= 8000
      ) {
        if (value.type === "final") this.finalAt = performance.now();
        this.onEvent?.({ type: value.type, id: value.id, text: value.text });
      } else throw failure("protocol");
    };
  }
  begin(id) {
    this.id = id;
    this.pending.clear();
    this.sentAudioMs = this.maxCreditWaitMs = 0;
    this.endAt = null;
    this.finalAt = null;
    this.noteProgress({ phase: "begin", state: "queued" });
    this.worker.send({ op: "begin", id, generation: this.generation });
  }
  audio(id, bytes) {
    if (id !== this.id || this.pending.size >= 24) return false;
    if (bytes?.byteLength !== 960) throw failure("protocol");
    const sequence = ++this.sequence;
    this.pending.set(sequence, performance.now());
    this.sentAudioMs += 20;
    this.worker.send({
      op: "audio",
      id,
      generation: this.generation,
      sequence,
      pcm: bytes.toString("base64"),
    });
    return true;
  }
  end(id) {
    this.endAt = performance.now();
    this.report({ phase: "end-queued", state: "queued" });
    this.worker.send({ op: "end", id, generation: this.generation });
  }
  diagnosticContext(lane, trace) {
    this.lane = lane === "system" ? "system" : "microphone";
    this.trace = require("./interaction-trace").merge([trace || {}]);
  }
  noteProgress(value) {
    const clean = cleanASR(value);
    for (const key of [
      "backend",
      "runtimeVersion",
      "pythonVersion",
      "mlxVersion",
      "chunkMs",
      "contextMs",
      "maxTokens",
      "reusePrefix",
    ])
      if (clean?.[key] !== undefined) this.metadata[key] = clean[key];
    this.progress = clean;
    this.progressAt = performance.now();
    this.report(clean);
  }
  diagnosticSnapshot() {
    const now = performance.now();
    return cleanASR({
      ...this.metadata,
      ...this.progress,
      workerId: this.workerId,
      lane: this.lane,
      generation: this.generation,
      segmentId: this.id ?? undefined,
      progressAgeMs: now - this.progressAt,
      pendingPackets: this.pending.size,
      pendingAudioMs: this.pending.size * 20,
      oldestPacketMs: this.pending.size
        ? now - this.pending.values().next().value
        : 0,
      maxCreditWaitMs: this.maxCreditWaitMs,
      sentAudioMs: this.sentAudioMs,
      ...(this.endAt != null && {
        endWaitMs: (this.finalAt ?? now) - this.endAt,
      }),
    });
  }
  report(value, code) {
    runtime.record("local-asr", {
      ...this.trace,
      interactionSource: this.lane === "system" ? "system" : "voice",
      source: this.source,
      stage: "recognizer",
      localSpeechCode: code,
      asr: cleanASR({
        ...this.diagnosticSnapshot(),
        lastPhase: this.progress?.phase,
        ...value,
      }),
    });
  }
  cancel() {
    if (this.closed) return;
    this.report({ phase: "cancel", state: "cancelled" });
    this.generation++;
    this.pending.clear();
    this.id = null;
    this.trace = {};
    this.endAt = null;
    this.finalAt = null;
    this.sentAudioMs = this.maxCreditWaitMs = 0;
    this.progress = { phase: "cancel", state: "cancelled" };
    this.progressAt = performance.now();
    this.worker.send({ op: "cancel", generation: this.generation });
  }
  suspend() {
    this.report({ phase: "suspend", state: "completed" });
    this.onEvent = this.onWritable = null;
    this.cancel();
  }
  resume() {
    this.report({ phase: "resume", state: "ready" });
    return this.ready;
  }
  close() {
    if (this.closed) return;
    this.report({ phase: "close", state: "completed" });
    this.closed = true;
    this.worker.close();
  }
}
class CosyVoice {
  constructor(settings, options) {
    this.voice = "local-reference";
    this.source = "cosyvoice";
    this.sequence = 0;
    this.settings = settings;
    this.options = options;
    this.ensureWorker();
  }
  ensureWorker() {
    if (this.closed)
      throw new DOMException("Local speech closed", "AbortError");
    if (!this.worker || this.worker.closed) {
      const worker = (this.worker = new Worker(
        this.settings,
        "tts",
        this.options,
      ));
      worker.onError = (error) => {
        if (this.worker === worker) this.active?.fail(error);
      };
      worker.onEvent = (value) => {
        if (this.worker === worker) this.active?.receive(value);
      };
    }
    return this.worker;
  }
  async prewarm() {
    await this.ensureWorker().ready;
  }
  async voices(signal) {
    await this.ensureWorker().ready;
    signal?.throwIfAborted();
    return [{ name: this.voice, locale: "zh-CN" }];
  }
  synthesize = async (text, rate, signal) => {
    signal.throwIfAborted();
    const worker = this.ensureWorker();
    await worker.ready;
    signal.throwIfAborted();
    if (this.active) throw failure("protocol");
    const id = ++this.sequence,
      queue = [];
    let done = false,
      error,
      wake,
      timer;
    const notify = () => {
      const resolve = wake;
      wake = null;
      resolve?.();
    };
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => worker.fail("timeout"), 30000);
    };
    const session = {
      fail: (value) => {
        if (error) return;
        error = value;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (this.active === session) this.active = null;
        notify();
        // Upstream CosyVoice starts inference threads without a cooperative
        // cancellation/join API. Closing just its generator can leak work and
        // caches. Retire this process on an unfinished reply; the next demand
        // loads a fresh worker. Successful replies keep their model warm.
        if (!done && !worker.failing) worker.close();
      },
      receive: (value) => {
        if (value.id !== id) return;
        if (value.type === "ended") {
          if (!session.sequence || done) throw failure("protocol");
          done = true;
          clearTimeout(timer);
          notify();
          return;
        }
        if (
          done ||
          value.type !== "audio" ||
          queue.length >= 4 ||
          !Number.isSafeInteger(value.sequence) ||
          value.sequence !== session.sequence + 1 ||
          value.sampleRate !== worker.info.sampleRate ||
          typeof value.pcm !== "string" ||
          value.pcm.length > 65536
        )
          throw failure("protocol");
        const data = Buffer.from(value.pcm, "base64");
        if (
          !data.length ||
          data.length % 4 ||
          data.length > Math.ceil(value.sampleRate / 10) * 4
        )
          throw failure("protocol");
        const samples = Float32Array.from({ length: data.length / 4 }, (_, i) =>
          data.readFloatLE(i * 4),
        );
        if (samples.some((n) => !Number.isFinite(n) || Math.abs(n) > 1.01))
          throw failure("protocol");
        session.sequence = value.sequence;
        queue.push({ samples, sampleRate: value.sampleRate });
        refresh();
        notify();
      },
      sequence: 0,
    };
    this.active = session;
    const abort = () => {
      session.fail(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    refresh();
    worker.send({
      op: "speak",
      id,
      text: text.slice(0, 12000),
      // Streaming upstream does not support speed changes. Keep the saved
      // system rate intact; the experimental UI documents fixed 1x output.
      rate: 1,
    });
    const owner = this;
    const retire = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (!done) worker.close();
      if (owner.active === session) owner.active = null;
    };
    const chunks = (async function* () {
      try {
        while (true) {
          signal.throwIfAborted();
          if (error) throw error;
          if (queue.length) {
            const value = queue.shift();
            yield value;
            if (!worker.closed && !done) worker.send({ op: "credit", id });
          } else if (done) break;
          else
            await new Promise((resolve) => {
              wake = resolve;
            });
        }
      } finally {
        retire();
      }
    })();
    // Async generators do not enter their finally if returned before the
    // first pull. Explicit retirement also handles that preparation race.
    const finish = chunks.return.bind(chunks);
    chunks.return = (...args) => {
      session.fail(new DOMException("Speech stream retired", "AbortError"));
      retire();
      return finish(...args);
    };
    return {
      sampleRate: worker.info.sampleRate,
      backend: "cosyvoice",
      chunks,
    };
  };
  close() {
    this.closed = true;
    this.active?.fail(new DOMException("Local speech closed", "AbortError"));
    this.worker.close();
  }
}
// Keep the original named adapter for embedders/tests without silently routing
// an Apple preference into a local model.
class FunASRSpeech extends LocalASRSpeech {
  constructor(settings, options) {
    super({ ...settings, asr: "funasr" }, options);
  }
}
module.exports = {
  preferences,
  validate,
  Worker,
  LocalASRSpeech,
  FunASRSpeech,
  CosyVoice,
};
