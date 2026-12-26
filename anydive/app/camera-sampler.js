(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CameraSampler = api;
})(globalThis, function () {
  // Local preview is not the model transport. There is one encode + IPC in
  // flight, no catch-up timer and no queue of images waiting behind speech.
  class Sampler {
    constructor({
      encode,
      send,
      intervalMs = 600,
      maxAgeMs = 1500,
      clock = () => performance.now(),
      timestamp = () => performance.timeOrigin + performance.now(),
      schedule = (callback, delay) => setTimeout(callback, delay),
      cancel = (timer) => clearTimeout(timer),
    }) {
      Object.assign(this, {
        encode,
        send,
        intervalMs,
        maxAgeMs,
        clock,
        timestamp,
        schedule,
        cancel,
      });
      this.sequence = 0;
      this.generation = 0;
      this.epoch = null;
      this.job = null;
      this.timer = null;
    }
    start(epoch) {
      if (!Number.isSafeInteger(epoch) || epoch < 0) return;
      if (this.epoch === epoch) return;
      this.stop();
      this.epoch = epoch;
      if (!this.job) void this.tick();
    }
    stop() {
      this.generation++;
      this.epoch = null;
      this.cancel(this.timer);
      this.timer = null;
      // An encoder/IPC cannot be cancelled here. Keep its slot occupied until
      // completion, and discard the result if this camera lifetime changed.
    }
    async tick() {
      if (this.job || this.epoch === null) return;
      const job = (this.job = {
        generation: this.generation,
        epoch: this.epoch,
        at: this.clock(),
        capturedAt: this.timestamp(),
      });
      try {
        const image = await this.encode();
        if (
          !image ||
          this.generation !== job.generation ||
          this.clock() - job.at > this.maxAgeMs
        )
          return;
        await this.send({
          image,
          epoch: job.epoch,
          sequence: ++this.sequence,
          capturedAt: job.capturedAt,
        });
      } catch {
        // Permission/source changes or a failed encode do not stop the mic.
        // Retry by sampling a NEW frame, never replay the failed image.
      } finally {
        this.job = null;
        if (this.epoch !== null) {
          const wait =
            this.generation === job.generation
              ? Math.max(0, this.intervalMs - (this.clock() - job.at))
              : 0;
          this.timer = this.schedule(() => {
            this.timer = null;
            void this.tick();
          }, wait);
        }
      }
    }
  }
  function jpeg(canvas, quality = 0.8) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) return resolve(null);
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        },
        "image/jpeg",
        quality,
      );
    });
  }
  return { Sampler, jpeg };
});
