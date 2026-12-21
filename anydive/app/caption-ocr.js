const { Worker } = require("node:worker_threads");

// One persistent worker keeps the OCR model loaded between screen samples.
class CaptionOcr {
  constructor({ worker, timeout = 4000 } = {}) {
    this.spawn =
      worker ||
      (() =>
        new Worker(require.resolve("./caption-ocr-worker"), {
          stdout: true,
          stderr: true,
          env: {},
        }));
    this.timeout = timeout;
    this.instance = null;
    this.sequence = 0;
    this.pending = new Map();
  }
  open() {
    if (this.instance) return this.instance;
    const instance = (this.instance = this.spawn());
    instance.on("message", (message) => {
      this.finish(message?.id, {
        text: typeof message.text === "string" ? message.text : "",
        confidence: Number(message.confidence) || 0,
      });
    });
    const fail = () => {
      if (this.instance === instance) this.instance = null;
      for (const id of [...this.pending.keys()])
        this.finish(id, { text: "", confidence: 0 });
    };
    instance.on("error", fail);
    instance.on("exit", fail);
    return instance;
  }
  finish(id, result) {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.cleanup();
    entry.resolve(result);
  }
  recognize({ width, height, data, bgra = true }, signal) {
    if (signal?.aborted) return Promise.resolve({ text: "", confidence: 0 });
    let instance;
    try {
      instance = this.open();
    } catch {
      return Promise.resolve({ text: "", confidence: 0 });
    }
    const id = ++this.sequence;
    return new Promise((resolve) => {
      const empty = () => this.finish(id, { text: "", confidence: 0 });
      const abort = () => empty();
      const timer = setTimeout(empty, this.timeout);
      this.pending.set(id, {
        resolve,
        timer,
        cleanup: () => signal?.removeEventListener("abort", abort),
      });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        instance.postMessage({ id, width, height, data, bgra });
      } catch {
        empty();
      }
    });
  }
  close() {
    const instance = this.instance;
    this.instance = null;
    for (const id of [...this.pending.keys()])
      this.finish(id, { text: "", confidence: 0 });
    if (instance) void instance.terminate().catch(() => {});
  }
}

module.exports = { CaptionOcr };
