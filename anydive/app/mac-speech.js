const path = require("node:path");
let binding,
  sequence = 0;
function nativeSpeech() {
  if (binding) return binding;
  const ffi = require("koffi");
  const lib = ffi.load(path.join(process.resourcesPath, "Speech.dylib"));
  binding = {
    open: lib.func("void anydive_speech_open(uint32_t, const char *, bool)"),
    begin: lib.func("bool anydive_speech_begin(uint32_t, uint32_t)"),
    audio: lib.func(
      "bool anydive_speech_audio(uint32_t, uint32_t, const void *, int32_t)",
    ),
    end: lib.func("void anydive_speech_end(uint32_t, uint32_t)"),
    cancel: lib.func("void anydive_speech_cancel(uint32_t)"),
    close: lib.func("void anydive_speech_close(uint32_t)"),
    read: lib.func(
      "int32_t anydive_speech_read(uint32_t, _Out_ void *, int32_t)",
    ),
  };
  return binding;
}
function speechLocale(language) {
  return (
    {
      zh: "zh-CN",
      "zh-Hans": "zh-CN",
      "zh-Hant": "zh-TW",
      yue: "zh-HK",
      en: "en-US",
      auto: "",
    }[language] ??
    language ??
    ""
  );
}
const errors = {
  permission:
    "Allow Speech Recognition for AnyDive in System Settings → Privacy & Security, then try again.",
  language:
    "Apple Speech does not support the selected language. Choose another language in Settings.",
  "on-device":
    "On-device recognition is unavailable for this language or Mac. Enable Dictation and download its language in System Settings, or explicitly allow Apple online recognition in AnyDive Settings.",
  unavailable:
    "Apple Speech is unavailable. Check Dictation and its language in System Settings, then try again.",
  overflow: "Audio processing fell behind. Microphone stopped.",
  recognition: "Apple speech recognition failed. Please restart voice input.",
};
class MacSpeech {
  constructor(
    language,
    allowOnline = false,
    translate = (s) => s,
    native = nativeSpeech(),
  ) {
    this.native = native;
    this.tr = translate;
    this.id = ++sequence;
    this.buffer = Buffer.alloc(65536);
    this.ready = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    native.open(this.id, speechLocale(language), !allowOnline);
    this.poll = setInterval(() => this.drain(), 25);
    this.timeout = setTimeout(
      () =>
        this.fail(
          "Speech recognition permission timed out. Start voice input again.",
        ),
      120000,
    );
  }
  drain() {
    try {
      for (let i = 0; i < 128 && !this.closed; i++) {
        const size = this.native.read(this.id, this.buffer, this.buffer.length);
        if (size === 0) break;
        if (size < 0 || size > this.buffer.length) throw Error();
        const event = JSON.parse(this.buffer.toString("utf8", 0, size));
        if (event.type === "ready") {
          clearTimeout(this.timeout);
          this.resolved = true;
          this.resolve(event);
        } else if (event.type === "error") {
          this.fail(errors[event.code] || errors.recognition);
        } else this.onEvent?.(event);
      }
    } catch {
      this.fail(errors.recognition);
    }
  }
  fail(message) {
    if (this.closed) return;
    const error = new Error(this.tr(message));
    if (!this.resolved) this.reject(error);
    else this.onEvent?.({ type: "error", message: error.message });
    this.close();
  }
  begin(id) {
    if (!this.native.begin(this.id, id))
      throw Error(this.tr(errors.recognition));
  }
  audio(id, bytes) {
    // Speech can finish on its worker queue before the final event is polled.
    // Keep unaccepted PCM in the adapter until that event advances the task.
    return this.native.audio(this.id, id, bytes, bytes.length / 2);
  }
  end(id) {
    this.native.end(this.id, id);
  }
  cancel() {
    if (!this.resolved) this.close();
    else if (!this.closed) this.native.cancel(this.id);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.poll);
    clearTimeout(this.timeout);
    this.native.close(this.id);
    if (!this.resolved) this.reject(Error("Cancelled"));
  }
}
module.exports = { MacSpeech, speechLocale };
