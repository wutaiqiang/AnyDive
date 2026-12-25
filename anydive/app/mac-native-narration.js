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
    resident = new ResidentNarration({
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
  cancelWarm() {
    this.warming?.controller.abort();
    this.warming = null;
  }
  synthesize(text, rate, signal, voice) {
    this.cancelWarm();
    return this.run(text, rate, signal, voice);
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
