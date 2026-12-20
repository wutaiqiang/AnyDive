const path = require("node:path");
const fs = require("node:fs");
const { Worker } = require("node:worker_threads");

function modelDirectory() {
  const bundled = path.join(process.resourcesPath || "", "local-voice");
  const directory = fs.existsSync(path.join(bundled, "asr", "tokens.txt"))
    ? bundled
    : path.join(__dirname, "../assets/local-voice");
  for (const name of [
    "asr/encoder.int8.onnx",
    "asr/decoder.onnx",
    "asr/joiner.int8.onnx",
    "asr/tokens.txt",
    "tts/model.int8.onnx",
    "tts/voices.bin",
    "tts/tokens.txt",
    "tts/lexicon-zh.txt",
  ])
    if (!fs.existsSync(path.join(directory, name)))
      throw Error(
        "The offline voice pack is missing. Install the latest Mac build, or run npm run voice:prepare from source.",
      );
  return directory;
}
function asrConfig(root) {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: path.join(root, "asr/encoder.int8.onnx"),
        decoder: path.join(root, "asr/decoder.onnx"),
        joiner: path.join(root, "asr/joiner.int8.onnx"),
      },
      tokens: path.join(root, "asr/tokens.txt"),
      numThreads: 2,
      provider: "cpu",
      debug: false,
    },
    decodingMethod: "greedy_search",
    enableEndpoint: false,
  };
}
function ttsConfig(root) {
  const folder = path.join(root, "tts");
  return {
    model: {
      kokoro: {
        model: path.join(folder, "model.int8.onnx"),
        voices: path.join(folder, "voices.bin"),
        tokens: path.join(folder, "tokens.txt"),
        lexicon: ["lexicon-zh.txt", "lexicon-us-en.txt"]
          .map((name) => path.join(folder, name))
          .join(","),
      },
      numThreads: 2,
      provider: "cpu",
      debug: false,
    },
    ruleFsts: ["date-zh.fst", "number-zh.fst", "phone-zh.fst"]
      .map((name) => path.join(folder, name))
      .join(","),
    maxNumSentences: 1,
  };
}
class LocalSpeech {
  constructor(root = modelDirectory(), CreateWorker = Worker) {
    this.generation = this.depth = 0;
    this.timeoutMessage =
      "Offline speech recognition timed out. Restart voice input.";
    this.worker = new CreateWorker(
      path.join(__dirname, "local-voice-worker.js"),
      { workerData: { mode: "asr", root } },
    );
    this.ready = new Promise((resolve, reject) => {
      this.rejectReady = reject;
      this.timer = setTimeout(() => this.fail(), 60000);
      this.worker.on("message", (event) => {
        if (this.closed) return;
        if (event.type === "ready") {
          clearTimeout(this.timer);
          resolve({ onDevice: true });
          return;
        }
        if (event.type === "error") return this.fail();
        if (event.generation !== this.generation) return;
        if (event.type === "writable") {
          this.depth = Math.max(0, this.depth - 1);
          this.onWritable?.();
        } else this.onEvent?.(event);
      });
      this.worker.on("error", () => this.fail());
      this.worker.on("exit", () => {
        if (!this.closed) this.fail();
      });
    });
  }
  send(type, data = {}) {
    this.worker.postMessage({ type, generation: this.generation, ...data });
  }
  begin(id) {
    this.send("begin", { id });
  }
  audio(id, chunk) {
    if (this.closed || this.depth >= 20) return false;
    this.depth++;
    this.send("audio", { id, chunk });
    return true;
  }
  end(id) {
    this.send("end", { id });
  }
  cancel() {
    if (this.closed) return;
    this.generation++;
    this.depth = 0;
    this.send("cancel");
  }
  fail() {
    if (this.closed) return;
    const message = "Offline voice engine failed. Restart voice input.";
    this.rejectReady(Error(message));
    this.onEvent?.({ type: "error", message });
    this.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.rejectReady(new DOMException("Voice closed", "AbortError"));
    void this.worker.terminate();
  }
}
module.exports = { LocalSpeech, modelDirectory, asrConfig, ttsConfig };
