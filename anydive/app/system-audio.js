const path = require("node:path");

// ScreenCaptureKit can capture the audio this computer is playing alongside
// the screen. The audio-only native stream has separate ownership from the
// screenshot stream, so camera/preview changes cannot silently terminate ASR.
function bridge({ recording = false } = {}) {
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
    const prefix = recording ? "anydive_record_audio" : "anydive_audio";
    return {
      start: lib.func(`void ${prefix}_start(uint32_t)`),
      stop: lib.func(`void ${prefix}_stop(void)`),
      read: lib.func(`int ${prefix}_read(uint32_t, double, void *, int)`),
      time: lib.func("double anydive_time(void)"),
      calls: optional(`int ${prefix}_calls(void)`),
      samples: optional(`int ${prefix}_frames(void)`),
      failed: optional(`int ${prefix}_failed(void)`),
      stage: optional(`int ${prefix}_stage(void)`),
      code: optional(`int ${prefix}_error_code(void)`),
    };
  } catch {
    return null;
  }
}

// 24 kHz mono Int16 PCM, handed out from the native ring buffer.
class SystemAudio {
  constructor({ api = bridge(), onAudio, onError, onState, delay } = {}) {
    this.api = api;
    this.onAudio = onAudio;
    this.onError = onError;
    this.onState = onState;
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
    this.restarts = 0;
    this.tail = new Int16Array(0);
    this.tailStart = 0;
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
      restarts: this.restarts,
    };
  }
  nativeInfo() {
    try {
      return {
        calls: this.api?.calls?.() ?? -1,
        samples: this.api?.samples?.() ?? -1,
        failed: this.api?.failed?.() ?? -1,
        stage: this.api?.stage?.() ?? -1,
        code: this.api?.code?.() ?? 0,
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
    this.restarts = 0;
    this.tail = new Int16Array(0);
    const token = ++this.sequence;
    try {
      this.api.start?.(displayId);
    } catch {
      this.lastError = "native audio bridge unavailable";
      this.stop();
      this.onError?.(this.lastError);
      return false;
    }
    this.onState?.("started");
    void this.pump(token);
    return true;
  }
  stop() {
    const wasRunning = this.running;
    this.running = false;
    this.displayId = 0;
    this.tail = new Int16Array(0);
    this.sequence++;
    if (wasRunning) {
      try {
        this.api?.stop?.();
      } catch {}
    }
  }
  async pump(token) {
    while (this.running && token === this.sequence) {
      const count = await this.read(token);
      if (!this.running || token !== this.sequence) return;
      if (count < 0) {
        this.errors++;
        this.misses++;
        // Report the first failure so a broken audio path is visible in
        // diagnostics instead of dying silently.
        if (this.misses === 1)
          this.onError?.(this.lastError || "system audio read failed");
        if (this.misses >= 3) {
          if (this.restarts >= 3) {
            this.onError?.("system audio gave up after repeated read errors");
            this.stop();
            this.onState?.("failed");
            return;
          }
          this.restarts++;
          this.onState?.("retry");
          try {
            this.api.stop?.();
          } catch {}
          await this.delay(500 * 2 ** (this.restarts - 1));
          if (!this.running || token !== this.sequence) return;
          try {
            this.api.start?.(this.displayId);
            this.cursor = 0;
            this.tail = new Int16Array(0);
            this.misses = 0;
            this.onState?.("started");
          } catch {
            this.lastError = "native audio bridge unavailable";
          }
          continue;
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
    // Never share a writable FFI buffer with an old in-flight read after a
    // stop/start or display switch. The old callback cannot corrupt new PCM.
    const buffer = Buffer.allocUnsafe(16 + 9600);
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
          buffer,
          buffer.length,
          (error, count) => {
            if (token !== this.sequence) return finish(0);
            if (error) {
              this.lastError = String(error.message || error);
              return finish(-1);
            }
            if (count < 0) {
              this.lastError =
                count === -3
                  ? "audio capture not running"
                  : count === -4
                    ? "audio display changed"
                    : "capture failed";
              return finish(-1);
            }
            if (count === 0) return finish(0);
            if (
              !Number.isSafeInteger(count) ||
              count % 2 ||
              count > buffer.length - 16
            ) {
              this.lastError = "invalid native audio packet";
              return finish(-1);
            }
            const start = buffer.readDoubleLE(0);
            if (!Number.isFinite(start) || start < 0) {
              this.lastError = "invalid native audio timestamp";
              return finish(-1);
            }
            const samples = Math.floor(count / 2);
            if (samples <= 0) return finish(0);
            const pcm = new Int16Array(samples);
            for (let i = 0; i < samples; i++)
              pcm[i] = buffer.readInt16LE(16 + i * 2);
            this.cursor = start + samples / 24;
            this.frames += 1;
            // ScreenCaptureKit can return <20 ms per read. Reframe before
            // BOTH envelope detection and ASR; otherwise short native packets
            // produce neither a bleed envelope nor a speech frame.
            if (
              this.tail.length &&
              Math.abs(start - (this.tailStart + this.tail.length / 24)) > 3
            )
              this.tail = new Int16Array(0);
            const alignedStart = this.tail.length ? this.tailStart : start;
            const combined = new Int16Array(this.tail.length + pcm.length);
            combined.set(this.tail);
            combined.set(pcm, this.tail.length);
            const length = Math.floor(combined.length / 480) * 480;
            this.tail = combined.slice(length);
            this.tailStart = alignedStart + length / 24;
            try {
              if (length)
                this.onAudio?.({
                  start: alignedStart,
                  pcm: combined.slice(0, length),
                });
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
