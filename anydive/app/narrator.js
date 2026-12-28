const observation = require("./runtime-diagnostics");
// Bounded but long enough for a requested article reading, not only chat.
const maxSpeechCharacters = 12000;
let speechSequence = 0;
function speechTrace(streamed) {
  const origin = require("./interaction-trace").current();
  const id = observation.enabled() ? ++speechSequence : undefined;
  const started = performance.now();
  const report = (audioPhase, state, values = {}) => {
    if (id === undefined) return;
    observation.record("narration", {
      ...origin,
      speechId: id,
      stage: "narration",
      audioPhase,
      state,
      streamed,
      durationMs: Math.round(performance.now() - started),
      ...values,
    });
  };
  report("narration", "started");
  return { id, report };
}
const errorDetails = (error) => require("./diagnostics").errorFields(error);
function prepareSpeech(
  text,
  rate,
  signal,
  spawn,
  voice,
  trace,
  engine,
  streaming = false,
  segment = {},
) {
  const parentTrace = trace;
  trace = {
    ...parentTrace,
    report: (phase, state, fields) =>
      parentTrace.report(phase, state, { ...segment, ...fields }),
  };
  const started = performance.now();
  const attempt = async (number) => {
    trace.report("synthesis", number === 1 ? "started" : "retry", {
      attempt: number,
      textLength: text.length,
      source: engine ? engine.source || "sherpa" : "macos",
    });
    try {
      const synthesize =
        engine?.synthesize ||
        require("./mac-narration")[
          streaming ? "synthesizeStream" : "synthesize"
        ];
      const spoken = engine
        ? require("./mac-narration").spokenText(text, voice?.locale)
        : text;
      const audio = await synthesize(spoken, rate, signal, spawn, voice);
      if (audio.chunks) {
        trace.report("synthesis", "ready", {
          attempt: number,
          source: engine?.source || "macos",
          sampleRate: audio.sampleRate,
          speechBackend: audio.backend,
          durationMs: Math.round(performance.now() - started),
        });
        return {
          ...audio,
          chunks: (async function* () {
            let duration = 0;
            try {
              for await (const chunk of audio.chunks) {
                duration += (chunk.samples.length / chunk.sampleRate) * 1000;
                yield chunk;
              }
              trace.report("synthesis", "completed", {
                attempt: number,
                source: engine?.source || "macos",
                sampleRate: audio.sampleRate,
                speechBackend: audio.backend,
                audioDurationMs: Math.round(duration),
                durationMs: Math.round(performance.now() - started),
              });
            } catch (error) {
              // Once PCM was handed to playback, never retry/replay this text.
              trace.report(
                "synthesis",
                signal.aborted ? "cancelled" : "failed",
                {
                  attempt: number,
                  source: engine?.source || "macos",
                  ...errorDetails(error),
                },
              );
              throw error;
            }
          })(),
        };
      }
      trace.report("synthesis", "completed", {
        attempt: number,
        source: engine ? engine.source || "sherpa" : "macos",
        sampleRate: audio.sampleRate,
        speechBackend: audio.backend || (engine ? "local" : "system-cli"),
        audioDurationMs: Math.round(
          (audio.samples.length / audio.sampleRate) * 1000,
        ),
        durationMs: Math.round(performance.now() - started),
      });
      return trace.id === undefined ? audio : { ...audio, speechId: trace.id };
    } catch (error) {
      trace.report("synthesis", signal.aborted ? "cancelled" : "failed", {
        attempt: number,
        source: engine ? engine.source || "sherpa" : "macos",
        ...errorDetails(error),
      });
      if (signal.aborted || number === 2) throw error;
      return attempt(2);
    }
  };
  const pending = attempt(1);
  pending.catch(() => {});
  return pending;
}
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
    child.stdin.end(
      require("./mac-narration").spokenText(text.slice(0, maxSpeechCharacters)),
    );
    return finished;
  }
  async sayWindows(text, rate, options) {
    const controller = (this.synthesis = new AbortController());
    try {
      const {
        chunks,
        narrationLanguage,
        speechRate,
        spokenText,
      } = require("./mac-narration");
      const language = narrationLanguage(text, options.language);
      const synthesize =
        this.windowsSpeech || require("./windows/narration").synthesize;
      for (const part of chunks(text.slice(0, maxSpeechCharacters))) {
        const audio = await synthesize(
          spokenText(part, language),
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
    const { chunks, narrationLanguage } = require("./mac-narration");
    const controller = (this.synthesis = new AbortController());
    const { signal } = controller;
    const trace = speechTrace(false);
    const engine =
      options.engine !== undefined ? options.engine : this.enginePreference?.();
    const parts = chunks(
      text.slice(0, maxSpeechCharacters),
      engine?.chunkPolicy,
    );
    let voice,
      captionCursor = 0;
    const prepare = (part) => {
      const at = text.indexOf(part, captionCursor);
      captionCursor = (at < 0 ? captionCursor : at) + part.length;
      const captionEnd = captionCursor;
      const pending = prepareSpeech(
        part,
        rate,
        signal,
        this.spawn,
        voice,
        trace,
        engine,
        !!this.playback.stream,
      ).then((audio) => ({
        ...audio,
        captionEnd,
        onProgress: options.onProgress,
      }));
      pending.catch(() => {});
      return pending;
    };
    try {
      const language = narrationLanguage(text, options.language);
      trace.report("voice-selection", "started", { locale: language });
      voice = await this.voiceFor(signal, language, options, engine);
      trace.report("voice-selection", "completed", {
        locale: voice.locale,
        supported: true,
      });
      signal.throwIfAborted();
      if (this.playback.stream) {
        let index = 1;
        await this.playContinuous(
          parts[0] ?? null,
          async () => parts[index++] ?? null,
          prepare,
          signal,
          trace,
          options.onProgress,
        );
        trace.report("narration", "completed");
        return;
      }
      let next = parts.length ? prepare(parts[0]) : null;
      for (let i = 0; i < parts.length; i++) {
        const audio = await next;
        signal.throwIfAborted();
        next = i + 1 < parts.length ? prepare(parts[i + 1]) : null;
        await this.playback(audio, signal);
      }
      trace.report("narration", "completed");
    } catch (error) {
      trace.report(
        "narration",
        signal.aborted ? "cancelled" : "failed",
        errorDetails(error),
      );
      if (!signal.aborted) throw error;
    } finally {
      controller.abort();
      if (this.synthesis === controller) this.synthesis = null;
    }
  }
  playContinuous(first, nextPart, prepare, signal, trace, onProgress) {
    // Open the renderer/AEC connection while the first PCM block is synthesized.
    const initial = first === null ? null : prepare(first);
    const chunks = (async function* () {
      let pending = initial;
      while (pending) {
        const audio = await pending;
        signal.throwIfAborted();
        // Native streaming owns one synthesis job until drained. Full-buffer
        // engines can safely prepare the following sentence while this plays.
        let following;
        if (!audio.chunks) {
          following = nextPart().then((part) =>
            part === null ? null : prepare(part),
          );
          following.catch(() => {});
          yield audio;
        } else {
          for await (const chunk of audio.chunks) {
            signal.throwIfAborted();
            yield { ...chunk, captionEnd: audio.captionEnd };
          }
          following = nextPart().then((part) =>
            part === null ? null : prepare(part),
          );
        }
        pending = await following;
      }
    })();
    return this.playback.stream(
      { chunks, speechId: trace.id, onProgress },
      signal,
    );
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
  async prewarm(language = "zh-CN", rate = 1) {
    if (this.speaking) return;
    const selected = this.enginePreference?.();
    if (selected) return selected.prewarm?.();
    const engine = require("./mac-native-narration").systemNarration();
    if (!engine) return;
    const voice = await this.voiceFor(
      new AbortController().signal,
      language === "auto" ? "zh-CN" : language,
      {},
      null,
    );
    if (!this.speaking)
      engine.prewarm(voice, require("./mac-narration").speechRate(rate));
  }
  async voiceFor(signal, language, options, engine) {
    if (engine) {
      const voices = await engine.voices(signal);
      signal.throwIfAborted();
      const voice = voices.find(
        (v) => v.name === (options?.voice || engine.voice),
      );
      if (!voice)
        throw Error(
          "Selected local voice is unavailable. Refresh voices in Settings.",
        );
      options?.onVoice?.({ locale: voice.locale, supported: true });
      return voice;
    }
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
    const engine =
      options.engine !== undefined ? options.engine : this.enginePreference?.();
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
          if (typeof value === "string")
            text = value.slice(0, maxSpeechCharacters);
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
    const { takeChunk, narrationLanguage } = require("./mac-narration");
    const controller = (this.synthesis = new AbortController());
    const { signal } = controller;
    const trace = speechTrace(true);
    let source = "";
    let cursor = 0;
    let chunkStart = 0;
    let segmentId = 0;
    let captionPosition = 0;
    // Caption progress denotes the currently playing range, not proof that
    // every phoneme in that range has finished (PCM may arrive in subchunks).
    const progress = (end) => {
      if (Number.isSafeInteger(end) && end > captionPosition) {
        captionPosition = end;
        trace.report("text-progress", "playing", { textEnd: end });
      }
      options.onProgress?.(end);
    };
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
          const next = takeChunk(rest, first, closed, engine?.chunkPolicy);
          if (next) {
            chunkStart = cursor;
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
      const captionEnd = cursor;
      const pending = prepareSpeech(
        part,
        rate,
        signal,
        narrator.spawn,
        voice,
        trace,
        engine,
        !!narrator.playback.stream,
        { segmentId: ++segmentId, textStart: chunkStart, textEnd: captionEnd },
      ).then((audio) => ({
        ...audio,
        captionEnd,
        onProgress: progress,
      }));
      pending.catch(() => {});
      return pending;
    };
    const loop = (async () => {
      try {
        // Choose the voice from real reply text, once the first chunk exists.
        const opening = await nextChunk();
        if (opening === null) {
          trace.report("narration", "completed", { textLength: 0 });
          return;
        }
        const language = narrationLanguage(source, options.language);
        trace.report("voice-selection", "started", { locale: language });
        const voice = await narrator.voiceFor(
          signal,
          language,
          options,
          engine,
        );
        trace.report("voice-selection", "completed", {
          locale: voice.locale,
          supported: true,
        });
        signal.throwIfAborted();
        if (narrator.playback.stream) {
          await narrator.playContinuous(
            opening,
            nextChunk,
            (part) => prepare(part, voice),
            signal,
            trace,
            progress,
          );
          trace.report("narration", "completed", {
            textLength: source.length,
            scheduledTextEnd: cursor,
            captionTextEnd: captionPosition,
          });
          return;
        }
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
        trace.report("narration", "completed", {
          textLength: source.length,
          scheduledTextEnd: cursor,
          captionTextEnd: captionPosition,
        });
      } catch (error) {
        trace.report("narration", signal.aborted ? "cancelled" : "failed", {
          ...errorDetails(error),
          textLength: source.length,
          scheduledTextEnd: cursor,
          captionTextEnd: captionPosition,
        });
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
        source = value.slice(0, maxSpeechCharacters);
        notify();
      },
      end() {
        if (!closed)
          trace.report("text-progress", "closed", {
            textLength: source.length,
            scheduledTextEnd: cursor,
            captionTextEnd: captionPosition,
          });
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
