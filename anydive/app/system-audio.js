const path = require("node:path");

// ScreenCaptureKit can capture the audio this computer is playing alongside
// the screen. Electron's loopback audio only exists on Windows, so macOS uses
// the same native stream that already provides screenshots.
function bridge() {
  if (process.platform !== "darwin") return null;
  try {
    const lib = require("koffi").load(
      path.join(process.resourcesPath, "Screen.dylib"),
    );
    const optional = (signature) => {
      try {
        return lib.func(signature);
      } catch {
        return null;
      }
    };
    return {
      read: lib.func("int anydive_audio_read(uint32_t, double, void *, int)"),
      time: lib.func("double anydive_time(void)"),
      calls: optional("int anydive_audio_calls(void)"),
      samples: optional("int anydive_audio_frames(void)"),
      failed: optional("int anydive_audio_failed(void)"),
    };
  } catch {
    return null;
  }
}

// 24 kHz mono Int16 PCM, handed out from the native ring buffer.
class SystemAudio {
  constructor({ api = bridge(), onAudio, onError, delay } = {}) {
    this.api = api;
    this.onAudio = onAudio;
    this.onError = onError;
    this.delay =
      delay || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.running = false;
    this.sequence = 0;
    this.displayId = 0;
    this.cursor = 0;
    this.misses = 0;
    this.frames = 0;
    this.errors = 0;
    this.lastError = "";
    this.buffer = Buffer.allocUnsafe(16 + 9600);
  }
  get available() {
    return !!this.api;
  }
  now() {
    return this.api?.time?.() ?? performance.now();
  }
  stats() {
    return {
      running: this.running,
      frames: this.frames,
      errors: this.errors,
      misses: this.misses,
      error: this.lastError || undefined,
    };
  }
  nativeInfo() {
    try {
      return {
        calls: this.api?.calls?.() ?? -1,
        samples: this.api?.samples?.() ?? -1,
        failed: this.api?.failed?.() ?? -1,
      };
    } catch {
      return undefined;
    }
  }
  start(displayId) {
    if (!this.api || !displayId) return false;
    if (this.running && this.displayId === displayId) return true;
    this.stop();
    this.running = true;
    this.displayId = displayId;
    this.cursor = 0;
    this.misses = 0;
    this.frames = 0;
    this.errors = 0;
    this.lastError = "";
    const token = ++this.sequence;
    void this.pump(token);
    return true;
  }
  stop() {
    this.running = false;
    this.displayId = 0;
    this.sequence++;
  }
  async pump(token) {
    while (this.running && token === this.sequence) {
      const count = await this.read(token);
      if (!this.running || token !== this.sequence) return;
      if (count < 0) {
        this.misses++;
        // Report the first failure so a broken audio path is visible in
        // diagnostics instead of dying silently.
        if (this.misses === 1)
          this.onError?.(this.lastError || "system audio read failed");
        if (this.misses > 40) {
          this.onError?.("system audio gave up after repeated read errors");
          this.stop();
          return;
        }
        await this.delay(120);
      } else {
        this.misses = 0;
        // A silent read (no audio frames yet) is normal while the computer
        // plays nothing. Pause briefly so polling does not spin a core.
        if (count === 0) await this.delay(20);
      }
    }
  }
  read(token) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        this.api.read.async(
          this.displayId,
          this.cursor,
          this.buffer,
          this.buffer.length,
          (error, count) => {
            if (token !== this.sequence) return finish(0);
            if (error) {
              this.lastError = String(error.message || error);
              return finish(-1);
            }
            if (count < 0) {
              this.lastError = "capture failed or display changed";
              return finish(-1);
            }
            if (count === 0) return finish(0);
            const start = this.buffer.readDoubleLE(0);
            const samples = Math.floor(count / 2);
            if (samples <= 0) return finish(0);
            const pcm = new Int16Array(samples);
            for (let i = 0; i < samples; i++)
              pcm[i] = this.buffer.readInt16LE(16 + i * 2);
            this.cursor = start + samples / 24;
            this.frames += 1;
            try {
              this.onAudio?.({ start, pcm });
            } catch {}
            finish(samples);
          },
        );
      } catch {
        this.lastError = "native audio bridge unavailable";
        finish(-1);
      }
    });
  }
}

module.exports = { SystemAudio, bridge };
