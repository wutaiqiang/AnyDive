// Identity inference and feature extraction must not block microphone/camera
// IPC. Templates and profile policy stay in the main process; this worker
// receives PCM only and returns an embedding, never an admission decision.
const {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} = require("node:worker_threads");
if (!isMainThread) {
  const { VoiceprintModel } = require("./voiceprint");
  const model = new VoiceprintModel(workerData || {});
  let serial = Promise.resolve();
  parentPort.on("message", (message) => {
    serial = serial.then(async () => {
      try {
        if (
          !(message.samples instanceof Float32Array) ||
          !Number.isInteger(message.id) ||
          ![8000, 16000, 22050, 24000, 44100, 48000].includes(message.rate) ||
          message.samples.length > message.rate * 30
        )
          throw Error("Invalid identity audio");
        const embedding = await model.embedWindowed(
          message.samples,
          message.rate,
        );
        parentPort.postMessage({ id: message.id, embedding }, [
          embedding.buffer,
        ]);
      } catch {
        parentPort.postMessage({ id: message.id, error: true });
      }
    });
  });
} else {
  class VoiceprintWorker {
    constructor(options = {}) {
      this.options = options;
      this.pending = new Map();
      this.sequence = 0;
    }
    embedWindowed(samples, rate = 24000) {
      if (
        this.closed ||
        !(samples instanceof Float32Array) ||
        !samples.length ||
        samples.length > rate * 30 ||
        this.pending.size >= 3
      )
        return Promise.reject(Error("Identity worker unavailable or busy."));
      if (!this.worker) {
        this.worker = new Worker(__filename, { workerData: this.options });
        this.worker.on("message", (value) => {
          const p = this.pending.get(value?.id);
          if (!p) return;
          this.pending.delete(value.id);
          clearTimeout(p.timer);
          if (value.error || !(value.embedding instanceof Float32Array))
            p.reject(Error("Identity inference failed."));
          else p.resolve(value.embedding);
        });
        this.worker.on("error", () => this.fail());
        this.worker.on("exit", () => {
          if (!this.closed) this.fail();
        });
      }
      const id = ++this.sequence,
        pcm = new Float32Array(samples);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => this.fail(), 15000);
        timer.unref?.();
        this.pending.set(id, { resolve, reject, timer });
        try {
          this.worker.postMessage({ id, samples: pcm, rate }, [pcm.buffer]);
        } catch {
          this.fail();
        }
      });
    }
    fail() {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(Error("Identity inference failed."));
      }
      this.pending.clear();
      // A failed worker remains closed, not an implicit owner verdict or an
      // unbounded restart loop. Settings/relaunch can explicitly recreate it.
      this.closed = true;
      void this.worker?.terminate();
    }
    async close() {
      this.fail();
      await this.worker?.terminate();
    }
  }
  module.exports = { VoiceprintWorker };
}
