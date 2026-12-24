class Narrator {
  constructor(
    spawn = require("node:child_process").spawn,
    platform = "darwin",
    playback,
    windowsSpeech,
  ) {
    this.windows = platform === "win32";
    this.windowsSpeech = windowsSpeech;
    this.spawn = spawn;
    this.playback = playback;
  }
  get speaking() {
    return !!this.child || !!this.synthesis;
  }
  get directOutput() {
    return !this.playback;
  }
  get blocksMicrophone() {
    return !!this.child;
  }
  stop() {
    const synthesis = this.synthesis;
    this.synthesis = null;
    synthesis?.abort();
    const old = this.child;
    this.child = null;
    if (old && old.exitCode === null) old.kill();
    this.complete?.();
  }
  say(text, rate, options = {}) {
    this.stop();
    if (typeof text !== "string" || !text.trim()) return;
    if (this.windows) return this.sayWindows(text, rate, options);
    if (!this.directOutput) return this.sayThroughPlayback(text, rate, options);
    const executable = "/usr/bin/say";
    const args = [];
    const child = (this.child = this.spawn(executable, args, {
      windowsHide: true,
      stdio: ["pipe", "ignore", "ignore"],
    }));
    let complete, fail;
    const finished = new Promise((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });
    this.complete = complete;
    const clear = () => {
      if (this.child === child) this.child = null;
    };
    child.once("error", () => {
      clear();
      fail(Error("Speech playback failed."));
    });
    child.once("exit", (code) => {
      clear();
      if (code && !child.killed) fail(Error("Speech playback failed."));
      else complete();
    });
    child.stdin.on("error", () => {});
    child.stdin.end(text.slice(0, 3000).replace(/[\[\]]/g, " "));
    return finished;
  }
  async sayWindows(text, rate, options) {
    const controller = (this.synthesis = new AbortController());
    try {
      const {
        chunks,
        narrationLanguage,
        speechRate,
      } = require("./mac-narration");
      const language = narrationLanguage(text, options.language);
      const synthesize =
        this.windowsSpeech || require("./windows/narration").synthesize;
      for (const part of chunks(text.slice(0, 3000))) {
        const audio = await synthesize(
          part,
          speechRate(rate ?? 1),
          language,
          controller.signal,
        );
        controller.signal.throwIfAborted();
        options.onVoice?.({ locale: language, supported: true });
        await this.playback(audio, controller.signal);
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (this.synthesis === controller) this.synthesis = null;
    }
  }
  async sayThroughPlayback(text, rate, options) {
    const {
      chunks,
      synthesize,
      narrationLanguage,
    } = require("./mac-narration");
    const controller = (this.synthesis = new AbortController());
    const { signal } = controller;
    const parts = chunks(text.slice(0, 3000));
    let voice;
    const prepare = (part) => {
      const attempt = (retry) =>
        synthesize(part, rate, signal, this.spawn, voice).catch((error) => {
          if (signal.aborted || !retry) throw error;
          return attempt(false);
        });
      const pending = attempt(true);
      // Prefetch the next sentence while the current one is playing.
      pending.catch(() => {});
      return pending;
    };
    try {
      const language = narrationLanguage(text, options.language);
      voice = await this.voiceFor(signal, language, options);
      signal.throwIfAborted();
      let next = parts.length ? prepare(parts[0]) : null;
      for (let i = 0; i < parts.length; i++) {
        const audio = await next;
        signal.throwIfAborted();
        next = i + 1 < parts.length ? prepare(parts[i + 1]) : null;
        await this.playback(audio, signal);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      controller.abort();
      if (this.synthesis === controller) this.synthesis = null;
    }
  }
  async availableVoices(signal = new AbortController().signal) {
    signal.throwIfAborted();
    if (this.voices && Date.now() - this.voicesAt < 600000) return this.voices;
    // Discovery is shared by settings, warm-up and narration, not by a turn's
    // lifetime. Cancelling one speaker must not cancel another caller's list.
    if (!this.voiceDiscovery) {
      this.voiceDiscovery = require("./mac-narration")
        .listVoices(new AbortController().signal, this.spawn)
        .then((voices) => {
          if (voices.length || !this.voices) this.voices = voices;
          this.voicesAt = Date.now();
          return this.voices;
        })
        .catch((error) => {
          if (this.voices) {
            this.voicesAt = Date.now();
            return this.voices;
          }
          throw error;
        })
        .finally(() => {
          this.voiceDiscovery = null;
        });
    }
    let aborted;
    const cancelled = new Promise((_, reject) => {
      aborted = () => reject(signal.reason);
      signal.addEventListener("abort", aborted, { once: true });
    });
    try {
      const voices = await Promise.race([this.voiceDiscovery, cancelled]);
      signal.throwIfAborted();
      return voices;
    } finally {
      signal.removeEventListener("abort", aborted);
    }
  }
  async voiceFor(signal, language, options) {
    const { selectVoice } = require("./mac-narration");
    const voices = await this.availableVoices(signal);
    const voice = selectVoice(
      voices,
      language,
      options?.voice ?? this.voicePreference?.(),
    );
    options?.onVoice?.({
      locale: voice?.locale || language,
      supported: !!voice,
    });
    if (!voice) {
      // Refresh on the next attempt so a newly downloaded voice works at once.
      this.voices = null;
      const error = Error("No installed system voice matches this reply.");
      error.code = "SPEECH_VOICE_MISSING";
      error.locale = language;
      throw error;
    }
    return voice;
  }
  // Speak text that is still arriving (a streamed model reply). Chunks are
  // synthesized and played as soon as each sentence is complete, so the first
  // words start before the full answer exists.
  sayStream(rate = 1, options = {}) {
    this.stop();
    const narrator = this;
    if (this.directOutput) {
      let text = "";
      let ended = false;
      let resolve, reject;
      const finished = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      finished.catch(() => {});
      return {
        push(value) {
          if (typeof value === "string") text = value.slice(0, 3000);
        },
        end() {
          if (!ended) {
            ended = true;
            Promise.resolve()
              .then(() => narrator.say(text, rate, options))
              .then(resolve, reject);
          }
          return finished;
        },
        cancel() {
          ended = true;
          narrator.stop();
          resolve();
        },
      };
    }
    const {
      takeChunk,
      synthesize,
      narrationLanguage,
    } = require("./mac-narration");
    const controller = (this.synthesis = new AbortController());
    const { signal } = controller;
    let source = "";
    let cursor = 0;
    let first = true;
    let closed = false;
    let wake = null;
    const notify = () => {
      const resume = wake;
      wake = null;
      resume?.();
    };
    const waitForText = () =>
      new Promise((resolve) => {
        const done = () => {
          signal.removeEventListener("abort", done);
          if (wake === done) wake = null;
          resolve();
        };
        wake = done;
        signal.addEventListener("abort", done, { once: true });
      });
    const nextChunk = async () => {
      for (;;) {
        signal.throwIfAborted();
        const rest = source.slice(cursor);
        if (rest) {
          const next = takeChunk(rest, first, closed);
          if (next) {
            cursor += rest.length - next.rest.length;
            first = false;
            if (next.chunk) return next.chunk;
            continue;
          }
        } else if (closed) return null;
        await waitForText();
      }
    };
    const prepare = (part, voice) => {
      const attempt = (retry) =>
        synthesize(part, rate, signal, narrator.spawn, voice).catch((error) => {
          if (signal.aborted || !retry) throw error;
          return attempt(false);
        });
      const pending = attempt(true);
      pending.catch(() => {});
      return pending;
    };
    const loop = (async () => {
      try {
        // Choose the voice from real reply text, once the first chunk exists.
        const opening = await nextChunk();
        if (opening === null) return;
        const language = narrationLanguage(source, options.language);
        const voice = await narrator.voiceFor(signal, language, options);
        signal.throwIfAborted();
        let audio = prepare(opening, voice);
        for (;;) {
          const ready = await audio;
          signal.throwIfAborted();
          // Start the next sentence's synthesis while this one plays.
          const following = nextChunk().then((part) =>
            part === null ? null : prepare(part, voice),
          );
          following.catch(() => {});
          await narrator.playback(ready, signal);
          signal.throwIfAborted();
          audio = await following;
          if (audio === null) break;
        }
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        controller.abort();
        if (narrator.synthesis === controller) narrator.synthesis = null;
      }
    })();
    // Surface failures only through end(); never as an unhandled rejection.
    loop.catch(() => {});
    return {
      push(value) {
        if (signal.aborted || typeof value !== "string") return;
        source = value.slice(0, 3000);
        notify();
      },
      end() {
        closed = true;
        notify();
        return loop;
      },
      cancel() {
        narrator.stop();
      },
    };
  }
}
module.exports = { Narrator };
