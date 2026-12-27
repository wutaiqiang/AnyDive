// One resident AVSpeechSynthesizer. No microphone, network, direct speaker
// output, or keep-alive work: the native object idles between real requests.
let resident,
  checked = false;
function systemNarration() {
  if (checked) return resident;
  checked = true;
  if (process.platform !== "darwin") return null;
  try {
    const lib = require("koffi").load(
      require("node:path").join(process.resourcesPath, "Speech.dylib"),
    );
    let readChunk, voices;
    try {
      readChunk = lib.func(
        "int32_t anydive_tts_read_chunk(uint32_t, _Out_ void *, int32_t)",
      );
    } catch {
      // Missing streaming symbol is a supported older native installation.
    }
    try {
      voices = lib.func("int32_t anydive_tts_voices(_Out_ void *, int32_t)");
    } catch {
      // Catalogs are optional too; older dylibs keep CLI discovery.
    }
    resident = new ResidentNarration({
      readChunk,
      voices,
      begin: lib.func("bool anydive_tts_begin(uint32_t, const char *)"),
      read: lib.func(
        "int32_t anydive_tts_read(uint32_t, _Out_ void *, int32_t)",
      ),
      cancel: lib.func("void anydive_tts_cancel(uint32_t)"),
      close: lib.func("void anydive_tts_close()"),
    });
  } catch {
    // An older installed dylib must still work through the existing say path.
  }
  return resident || null;
}
class ResidentNarration {
  constructor(native, { intervalMs = 15, timeoutMs = 5000 } = {}) {
    this.native = native;
    this.intervalMs = intervalMs;
    this.timeoutMs = timeoutMs;
    this.sequence = 0;
    this.warmed = new Set();
  }
  voices() {
    if (!this.native.voices) return [];
    const buffer = Buffer.alloc(512 * 1024);
    const size = this.native.voices(buffer, buffer.length);
    if (!Number.isInteger(size) || size <= 0 || size > buffer.length)
      throw Error("Invalid native speech voice list.");
    const voices = JSON.parse(buffer.toString("utf8", 0, size));
    const identifiers = new Set();
    if (!Array.isArray(voices) || voices.length > 1024)
      throw Error("Invalid native speech voice list.");
    return voices.map((voice) => {
      const safe = (v) =>
        typeof v === "string" &&
        v.length > 0 &&
        v.length <= 160 &&
        v === v.trim() &&
        !/[\p{Cc}]/u.test(v);
      if (
        !voice ||
        !safe(voice.identifier) ||
        !safe(voice.name) ||
        typeof voice.locale !== "string" ||
        !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/u.test(voice.locale) ||
        ![1, 2, 3].includes(voice.quality) ||
        identifiers.has(voice.identifier)
      )
        throw Error("Invalid native speech voice list.");
      identifiers.add(voice.identifier);
      return {
        identifier: voice.identifier,
        name: voice.name,
        locale: voice.locale,
        quality: voice.quality,
      };
    });
  }
  cancelWarm() {
    this.warming?.controller.abort();
    this.warming = null;
  }
  synthesize(text, rate, signal, voice) {
    this.cancelWarm();
    return this.run(text, rate, signal, voice);
  }
  get streaming() {
    return typeof this.native.readChunk === "function";
  }
  async stream(text, rate, signal, voice) {
    signal.throwIfAborted();
    this.cancelWarm();
    this.pending?.finish(new DOMException("Speech superseded", "AbortError"));
    const id = ++this.sequence;
    // Each iterator owns its buffer. A cancelled reader can never mutate the
    // next output's PCM, even if the native bridge returns late.
    const buffer = Buffer.alloc(4096 * 4 + 8);
    let closed = false,
      failure,
      timer,
      wake,
      sampleRate,
      total = 0;
    const finish = (error) => {
      if (closed) return;
      closed = true;
      failure = error;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      this.native.cancel(id);
      if (this.pending?.id === id) this.pending = null;
      wake?.();
    };
    const abort = () => finish(signal.reason);
    const timeout = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => finish(Error("Resident system speech timed out.")),
        this.timeoutMs,
      );
    };
    this.pending = { id, finish };
    signal.addEventListener("abort", abort, { once: true });
    const read = async () => {
      if (failure) throw failure;
      signal.throwIfAborted();
      if (closed) return null;
      timeout();
      for (;;) {
        if (failure) throw failure;
        signal.throwIfAborted();
        if (closed) return null;
        const size = this.native.readChunk(id, buffer, buffer.length);
        if (size === -2) {
          if (!total) throw Error("Invalid resident speech audio.");
          finish();
          return null;
        }
        if (size === 0) {
          await new Promise((resolve) => {
            const poll = setTimeout(done, this.intervalMs);
            function done() {
              clearTimeout(poll);
              wake = null;
              resolve();
            }
            wake = done;
          });
          continue;
        }
        if (size < 12 || size > buffer.length || (size - 8) % 4)
          throw Error("Invalid resident speech audio.");
        const frequency = buffer.readUInt32LE(0),
          count = buffer.readUInt32LE(4);
        if (
          ![16000, 22050, 24000, 44100, 48000].includes(frequency) ||
          (sampleRate && sampleRate !== frequency) ||
          count !== (size - 8) / 4 ||
          (total += count) > frequency * 120
        )
          throw Error("Invalid resident speech audio.");
        sampleRate = frequency;
        const samples = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          const value = buffer.readFloatLE(8 + i * 4);
          if (!Number.isFinite(value) || Math.abs(value) > 1.01)
            throw Error("Invalid resident speech audio.");
          samples[i] = Math.max(-1, Math.min(1, value));
        }
        // Backpressure is not a synthesis stall: only time an outstanding read,
        // not time spent waiting for renderer credits/connection setup.
        clearTimeout(timer);
        return { samples, sampleRate, backend: "system-resident" };
      }
    };
    try {
      if (
        !this.streaming ||
        !this.native.begin(
          id,
          JSON.stringify({
            text,
            rate,
            voice: voice?.name || "",
            identifier: voice?.identifier || "",
            locale: voice?.locale || "",
          }),
        )
      )
        throw Error("Resident system voice unavailable.");
      timeout();
      const first = await read();
      let consumed = false;
      return {
        sampleRate,
        backend: "system-resident",
        chunks: {
          async *[Symbol.asyncIterator]() {
            if (consumed) throw Error("Speech audio already consumed.");
            consumed = true;
            try {
              signal.throwIfAborted();
              if (failure) throw failure;
              yield first;
              for (;;) {
                const chunk = await read();
                if (!chunk) break;
                yield chunk;
              }
            } finally {
              finish();
            }
          },
        },
      };
    } catch (error) {
      finish(error);
      throw error;
    }
  }
  prewarm(voice, rate = 1) {
    const key = JSON.stringify([voice, rate]);
    if (this.pending || this.warmed.has(key)) return;
    const warming = { controller: new AbortController(), key };
    this.warming = warming;
    // Synthesized PCM is discarded, never sent to playback or recording.
    const text = /^zh/.test(voice.locale) ? "嗯。" : "Ready.";
    void this.run(text, rate, warming.controller.signal, voice)
      .then(() => {
        if (this.warming === warming) {
          this.warmed.add(key);
          if (this.warmed.size > 8)
            this.warmed.delete(this.warmed.values().next().value);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (this.warming === warming) this.warming = null;
      });
  }
  run(text, rate, signal, voice) {
    signal.throwIfAborted();
    this.pending?.finish(new DOMException("Speech superseded", "AbortError"));
    const id = ++this.sequence;
    const buffer = (this.buffer ||= Buffer.alloc(8 * 1024 * 1024 + 8));
    return new Promise((resolve, reject) => {
      let poll,
        timer,
        settled = false;
      const finish = (error, audio) => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        this.native.cancel(id);
        if (this.pending?.id === id) this.pending = null;
        if (error) reject(error);
        else resolve(audio);
      };
      const abort = () => finish(signal.reason);
      const check = () => {
        if (settled) return;
        try {
          signal.throwIfAborted();
          const size = this.native.read(id, buffer, buffer.length);
          if (!size) return;
          if (size < 8 || size > buffer.length || (size - 8) % 4)
            throw Error("Invalid resident speech audio.");
          const sampleRate = buffer.readUInt32LE(0),
            count = buffer.readUInt32LE(4);
          if (
            ![16000, 22050, 24000, 44100, 48000].includes(sampleRate) ||
            !count ||
            count !== (size - 8) / 4 ||
            count > sampleRate * 120
          )
            throw Error("Invalid resident speech audio.");
          const samples = new Float32Array(count);
          for (let i = 0; i < count; i++) {
            const value = buffer.readFloatLE(8 + i * 4);
            if (!Number.isFinite(value) || Math.abs(value) > 1.01)
              throw Error("Invalid resident speech audio.");
            samples[i] = Math.max(-1, Math.min(1, value));
          }
          finish(null, { samples, sampleRate, backend: "system-resident" });
        } catch (error) {
          finish(error);
        }
      };
      this.pending = { id, finish };
      signal.addEventListener("abort", abort, { once: true });
      try {
        if (
          !this.native.begin(
            id,
            JSON.stringify({
              text,
              rate,
              voice: voice?.name || "",
              identifier: voice?.identifier || "",
              locale: voice?.locale || "",
            }),
          )
        )
          throw Error("Resident system voice unavailable.");
        poll = setInterval(check, this.intervalMs);
        timer = setTimeout(
          () => finish(Error("Resident system speech timed out.")),
          this.timeoutMs,
        );
        if (signal.aborted) abort();
        else check();
      } catch (error) {
        finish(error);
      }
    });
  }
  close() {
    this.cancelWarm();
    this.pending?.finish(new DOMException("Speech closed", "AbortError"));
    this.native.close();
    this.buffer = null;
    this.warmed.clear();
  }
}
function closeSystemNarration() {
  resident?.close();
}
module.exports = { ResidentNarration, systemNarration, closeSystemNarration };
