// Local VAD runs independently of camera encoding, UI IPC and task planning.
// One worker per lease (mic/system never share recurrent state). The caller's
// generation still fences stale results; worker reset is ordered with scores.
const { Worker } = require("node:worker_threads");
const path = require("node:path");
class Silero {
  static async create() {
    const instance = new Silero(
      new Worker(path.join(__dirname, "silero-worker.js")),
    );
    try {
      await instance.ready;
      return instance;
    } catch (error) {
      await instance.close();
      throw error;
    }
  }
  constructor(worker) {
    this.worker = worker;
    this.sequence = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.timer = setTimeout(
        () => this.fail(Error("Local speech detection startup timed out.")),
        30000,
      );
      this.timer.unref?.();
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.ready.catch(() => {});
    worker.on("message", (value) => {
      if (value?.ready) {
        clearTimeout(this.timer);
        this.resolveReady();
        return;
      }
      if (value?.error) {
        this.fail(Error("Local speech detection worker failed."));
        return;
      }
      const request = this.pending.get(value?.id);
      if (request) {
        this.pending.delete(value.id);
        request.resolve(value.probability);
      }
    });
    worker.on("error", () =>
      this.fail(Error("Local speech detection worker failed.")),
    );
    worker.on("exit", () => {
      if (!this.closed)
        this.fail(Error("Local speech detection worker stopped."));
    });
  }
  score(bytes) {
    if (this.closed || this.failed)
      return Promise.reject(Error("Local speech detection is closed."));
    if (bytes?.byteLength !== 960 || this.pending.size >= 25)
      return Promise.reject(Error("Invalid or backlogged speech audio."));
    const id = ++this.sequence;
    // Copy only this PCM frame, never transfer a pooled Buffer's backing store.
    const samples = Uint8Array.from(bytes);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ id, samples }, [samples.buffer]);
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  reset() {
    if (!this.closed && !this.failed) this.worker.postMessage({ reset: true });
  }
  fail(error) {
    if (this.closed || this.failed) return;
    this.failed = true;
    clearTimeout(this.timer);
    this.rejectReady(error);
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
    void this.worker.terminate();
  }
  async close() {
    if (this.closed) return;
    this.fail(Error("Local speech detection closed."));
    this.closed = true;
    await this.worker.terminate();
  }
}
module.exports = { Silero };
