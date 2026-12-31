// A PCM speech adapter with the same begin/caption/final lifecycle as Dictation.
// Partial results are replaceable snapshots, never executable instructions.
const {
  spokenControl,
  enoughPartial,
  sameSpeech,
} = require("./partial-speech");
const { speechThreshold, SILENCE_THRESHOLD } = require("./speech-threshold");
// Audio IPC can deliver several hundred ms together after a busy renderer.
// Buffered *audio duration* is not how long the detector has been blocked.
const VAD_DEADLINE_MS = 500;
const MAX_VAD_FRAMES = 100; // hard 2 s memory bound, never an unbounded catch-up
class NativeDictation {
  constructor(speech, vad, callbacks, handlers = {}) {
    this.speech = speech;
    this.vad = vad;
    this.cb = require("./interaction-trace").callbacks(
      callbacks,
      () => this.group?.interactionTrace,
    );
    this.tr = callbacks.translate || ((s) => s);
    this.releaseSpeech = handlers.closeSpeech || (() => speech.close());
    // Passive computer audio is a separate origin, never a microphone command.
    this.traceSource = handlers.traceSource === "system" ? "system" : "voice";
    this.clock = handlers.clock || (() => performance.now());
    this.emptyRetryCount = 0;
    this.retryAt = 0;
    this.sequence = this.generation = this.depth = 0;
    this.audioFrames = this.vadFrames = 0;
    this.vadQueue = new Map();
    this.vadScoreMs = this.maxVadScoreMs = 0;
    this.serial = Promise.resolve();
    this.reset();
    speech.onEvent = (event) => this.receive(event);
    speech.onWritable = () => {
      try {
        this.pump();
      } catch (error) {
        this.fail(error.message);
      }
    };
  }
  reset() {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    clearImmediate(this.pumpTimer);
    this.pumpTimer = null;
    clearTimeout(this.mergeTimer);
    clearTimeout(this.specTimer);
    for (const part of this.parts || []) clearTimeout(part.timer);
    this.parts = [];
    this.roll = [];
    this.on = this.quiet = this.frames = 0;
    this.suppressFrames = 0;
    this.hold = false;
    this.active = false;
    this.group = null;
    this.partialText = "";
  }
  get committed() {
    return this.parts.some((p) => p.ended && !p.done);
  }
  get pending() {
    return !!this.group;
  }
  quietFrames() {
    const value = Number(this.cb.quietFrames?.());
    return Number.isFinite(value)
      ? Math.max(4, Math.min(30, Math.round(value)))
      : 12;
  }
  mediaPlaying() {
    try {
      return !!this.cb.mediaPlaying?.();
    } catch {
      return false;
    }
  }
  // A playing video keeps the VAD active, so the quiet-frame endpoint can
  // never fire. Close a segment after a bounded window instead, much shorter
  // while media is detected as playing.
  maxPartFrames() {
    const value = Number(
      this.mediaPlaying()
        ? this.cb.mediaPartFrames?.()
        : this.cb.continuousPartFrames?.(),
    );
    if (Number.isFinite(value) && value >= 30) return Math.round(value);
    return this.mediaPlaying() ? 156 : 625;
  }
  snapshot() {
    let asr;
    try {
      asr = this.speech.diagnosticSnapshot?.();
    } catch {}
    return {
      ...(asr && { asr }),
      speechPhase: this.active
        ? "recording"
        : this.parts.some((p) => !p.done)
          ? "awaiting-final"
          : this.group
            ? "settling"
            : "idle",
      audioFrames: this.audioFrames,
      vadFrames: this.vadFrames,
      queuedVadFrames: this.depth,
      queuedVadMs: this.depth * 20,
      queuedVadAgeMs: this.vadQueue.size
        ? Math.max(
            0,
            Math.round(performance.now() - this.vadQueue.values().next().value),
          )
        : 0,
      vadScoreMs: Math.round(this.vadScoreMs),
      maxVadScoreMs: Math.round(this.maxVadScoreMs),
      vadScoreAgeMs:
        this.vadStartedAt == null
          ? 0
          : Math.max(0, Math.round(performance.now() - this.vadStartedAt)),
      quietMs: this.quiet * 32,
      count: this.parts.length,
      completedCount: this.parts.filter((p) => p.done).length,
      hasCaption: this.parts.some((p) => !!p.text),
      emptyRetryCount: this.emptyRetryCount,
      retryDelayMs: Math.max(0, Math.ceil(this.retryAt - this.clock())),
      queuedAudioMs: this.parts.reduce(
        (n, p) => n + (p.pcm?.length || 0) * 20,
        0,
      ),
    };
  }
  invalidate(clearCaption = true) {
    if (this.closed) return;
    this.generation++;
    this.emptyRetryCount = 0;
    this.retryAt = 0;
    if (this.active || this.on) this.suppress = true;
    this.speech.cancel();
    this.reset();
    if (clearCaption) this.cb.clear?.();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.vadDeadline);
    this.generation++;
    clearTimeout(this.audioRetirement?.timer);
    this.audioRetirement = null;
    this.releaseSpeech(this.failed === true);
    this.reset();
    // Terminate a stuck detector too: waiting for its score before closing
    // would leave the worker alive forever after a recovery deadline.
    return Promise.resolve()
      .then(() => this.vad.close(this.failed === true))
      .catch(() => {});
  }
  fail(message, cause = {}) {
    if (this.closed) return;
    const snapshot = this.snapshot();
    this.failed = true;
    this.close();
    this.cb.error(this.tr(message), { ...cause, ...snapshot });
  }
  recover(message, reason, details = {}) {
    if (this.closed || this.audioRetirement) return;
    clearTimeout(this.vadDeadline);
    this.vadDeadline = null;
    const now = performance.now();
    this.recoveries = (this.recoveries || []).filter((at) => now - at < 30000);
    if (this.recoveries.length >= 2)
      return this.fail(message, { reason, ...details });
    this.recoveries.push(now);
    const snapshot = {
      ...this.snapshot(),
      ...details,
      interactionTrace: this.group?.interactionTrace,
    };
    this.cb.abortSpeculate?.();
    // Drop this entire uncommitted utterance, not just its oldest words. A
    // truncated command must never acquire authority. Keep the microphone and
    // warm recognizer alive; late results carry retired part ids.
    try {
      this.invalidate(false);
    } catch {
      return this.fail(message, { reason, ...details });
    }
    if (details.backlogSource === "vad") {
      // One VAD stall/IPC burst is ONE incident. invalidate() retires its
      // generation, but its serial score and queued continuations still own
      // depth until they drain. Do not count each arriving PCM packet as a new
      // failure (or accept a truncated tail as a fresh command).
      const retirement = (this.audioRetirement = {});
      retirement.timer = setTimeout(() => {
        if (this.audioRetirement !== retirement || this.closed) return;
        this.fail(
          "Local speech detection did not recover. Please restart voice input.",
          {
            reason: "vad-timeout",
            backlogSource: "vad",
          },
        );
      }, 3000);
      retirement.timer.unref?.();
      void this.serial
        .then(() => {
          if (this.audioRetirement !== retirement || this.closed) return;
          clearTimeout(retirement.timer);
          this.audioRetirement = null;
          // Reset recurrent VAD state AFTER its outstanding score, without
          // reloading the warm ASR model or touching camera/TTS/active Goals.
          this.vad.reset?.();
        })
        .catch((error) => {
          if (!this.closed) this.fail(error.message);
        });
    }
    this.cb.recovered?.({ reason, ...snapshot });
  }
  watchVadQueue() {
    if (
      this.closed ||
      this.audioRetirement ||
      this.vadDeadline ||
      !this.vadQueue.size
    )
      return;
    const oldest = this.vadQueue.values().next().value;
    this.vadDeadline = setTimeout(
      () => {
        this.vadDeadline = null;
        if (this.closed || this.audioRetirement || !this.vadQueue.size) return;
        const age = performance.now() - this.vadQueue.values().next().value;
        if (age >= VAD_DEADLINE_MS)
          this.recover(
            "Audio processing fell behind. Microphone stopped.",
            "audio-backlog",
            { backlogSource: "vad" },
          );
        else this.watchVadQueue();
      },
      Math.max(1, VAD_DEADLINE_MS - (performance.now() - oldest)),
    );
    this.vadDeadline.unref?.();
  }
  audio(data, { voiceprint = true } = {}) {
    if (this.closed) return;
    if (data?.byteLength !== 960)
      return this.fail("Audio processing fell behind. Microphone stopped.", {
        reason: "audio-backlog",
        backlogSource: "input",
      });
    if (this.audioRetirement) return;
    if (this.depth >= MAX_VAD_FRAMES)
      return this.recover(
        "Audio processing fell behind. Microphone stopped.",
        "audio-backlog",
        { backlogSource: "vad" },
      );
    const chunk = Buffer.from(data);
    const queuedAt = performance.now();
    const generation = this.generation;
    const ticket = {};
    this.vadQueue.set(ticket, queuedAt);
    this.depth++;
    this.watchVadQueue();
    this.serial = this.serial
      .then(async () => {
        if (this.closed || generation !== this.generation) return;
        if (performance.now() - queuedAt >= VAD_DEADLINE_MS) {
          this.recover(
            "Audio processing fell behind. Microphone stopped.",
            "audio-backlog",
            { backlogSource: "vad" },
          );
          return;
        }
        this.vadStartedAt = performance.now();
        let probability;
        try {
          probability = await this.vad.score(chunk);
        } finally {
          this.vadScoreMs = performance.now() - this.vadStartedAt;
          this.maxVadScoreMs = Math.max(this.maxVadScoreMs, this.vadScoreMs);
          this.vadStartedAt = null;
        }
        if (!this.closed && generation === this.generation) {
          this.process(chunk, probability, voiceprint);
          if (this.group)
            this.group.audioQueueMs = Math.max(
              this.group.audioQueueMs || 0,
              performance.now() - queuedAt,
            );
        }
      })
      .catch((error) => {
        if (!this.closed && generation === this.generation)
          this.fail(error.message || "Local speech detection failed.");
      })
      .finally(() => {
        this.depth--;
        this.vadQueue.delete(ticket);
        if (!this.vadQueue.size) {
          clearTimeout(this.vadDeadline);
          this.vadDeadline = null;
        }
      });
  }
  process(chunk, probability, voiceprint = true) {
    if (this.closed) return;
    this.cb.pcm?.(chunk, voiceprint);
    this.audioFrames++;
    if (probability !== undefined) {
      this.vadFrames++;
      this.on = probability >= speechThreshold(this.cb) ? this.on + 1 : 0;
      this.quiet = probability < SILENCE_THRESHOLD ? this.quiet + 1 : 0;
      if (this.on === 1) this.candidate = performance.now();
      this.cb.level?.(probability);
    }
    if (this.suppress) {
      // Without a silence gap (continuous playback) the quiet endpoint never
      // clears suppression, so give it a hard ceiling as well.
      this.suppressFrames = (this.suppressFrames || 0) + 1;
      if (this.quiet >= this.quietFrames() || this.suppressFrames >= 62) {
        this.suppress = false;
        this.suppressFrames = 0;
        this.reset();
      }
      return;
    }
    if (!this.active) {
      // A length-based endpoint happens while sound is still loud (continuous
      // media). Wait for that group to flush instead of starting the next one
      // immediately.
      if (this.hold) {
        // Safety net: if the recognizer never returns a final, rotate the
        // group instead of keeping the microphone muted forever.
        if (++this.group.frames > 6000) {
          this.speech.cancel();
          this.reset();
        }
        return;
      }
      this.roll.push(chunk);
      if (this.roll.length > 15) this.roll.shift();
      if (this.on < (this.cb.onsetFrames?.() ?? 2)) return;
      clearTimeout(this.mergeTimer);
      const first = !this.group;
      this.group ??= {
        interactionTrace: require("./interaction-trace").create(
          this.traceSource,
        ),
        start: performance.now(),
        frames: 0,
        settleMs: this.cb.settleMs?.() ?? 0,
        onsetMs: Math.max(
          0,
          performance.now() - (this.candidate ?? performance.now()),
        ),
      };
      this.active = true;
      const generation = this.generation;
      this.cb.begin({
        first,
        time: performance.now(),
        preRollMs: this.roll.length * 20,
      });
      if (this.closed || generation !== this.generation) return;
      this.parts.push({
        id: ++this.sequence,
        pcm: this.roll,
        text: "",
        frames: 0,
      });
      this.roll = [];
    } else this.parts.at(-1).pcm.push(chunk);
    const part = this.parts.at(-1);
    part.frames++;
    if (++this.group.frames > 6000 || this.parts.length > 128) {
      // Continuous background audio (for example a playing video) should not
      // stop the microphone. Drop this oversized group and keep listening.
      this.speech.cancel();
      this.reset();
      return;
    }
    const byLength = part.frames >= this.maxPartFrames();
    if (this.quiet >= this.quietFrames() || byLength) {
      part.ended = true;
      this.active = false;
      this.group.end = performance.now();
      this.group.endpointMs = this.quiet * 32;
      this.cb.endpoint?.();
      if (byLength) this.hold = true;
    }
    this.pump();
  }
  pump() {
    if (this.closed) return;
    // A slow/finalizing native recognizer must not accumulate seconds of old
    // audio behind it, or drain hundreds of synchronous bridge calls in one
    // event-loop turn while camera/ASR timers are waiting.
    if (this.parts.reduce((n, p) => n + p.pcm.length, 0) > 250)
      return this.recover(
        "Audio processing fell behind. Microphone stopped.",
        "audio-backlog",
        { backlogSource: "recognizer" },
      );
    const part = this.parts.find((p) => !p.done);
    if (!part) {
      clearImmediate(this.pumpTimer);
      this.pumpTimer = null;
      return this.flush();
    }
    if (this.pumpTimer) return;
    if (!part.started) {
      const wait = this.retryAt - this.clock();
      if (wait > 0) {
        // A premature empty native final (e.g. Apple 1110) must not restart
        // both ears every 25 ms. Keep this new part's ordered PCM while waiting,
        // so recovery never recognizes just the tail of a new instruction.
        // Each ear owns its timer; microphone VAD/duck stays live throughout.
        if (!this.retryTimer) {
          this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            try {
              this.pump();
            } catch (error) {
              this.fail(error.message);
            }
          }, wait);
          this.retryTimer.unref?.();
        }
        return;
      }
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
      // Optional recognition hints, never a command or an action authority.
      // Older native adapters may not support them; audio must still start.
      try {
        this.speech.setContext?.(this.cb.context?.() || []);
      } catch {}
      try {
        this.speech.diagnosticContext?.(
          this.traceSource,
          this.group?.interactionTrace,
        );
      } catch {}
      this.speech.begin(part.id);
      part.started = true;
      part.timer = setTimeout(
        () =>
          this.recover(
            this.speech.timeoutMessage ||
              "Apple speech recognition timed out. Please restart voice input.",
            "recognition-timeout",
          ),
        55000,
      );
    }
    let sent = 0;
    const started = performance.now();
    for (const chunk of part.pcm) {
      if (this.speech.audio(part.id, chunk) === false) break;
      sent++;
      if (sent >= 12 || performance.now() - started >= 4) break;
    }
    part.pcm.splice(0, sent);
    if (part.pcm.length && sent) {
      this.pumpTimer = setImmediate(() => {
        this.pumpTimer = null;
        try {
          this.pump();
        } catch (error) {
          this.fail(error.message);
        }
      });
    }
    if (part.ended && !part.sentEnd && !part.pcm.length) {
      part.sentEnd = true;
      this.speech.end(part.id);
      clearTimeout(part.timer);
      part.timer = setTimeout(
        () =>
          this.recover(
            this.speech.timeoutMessage ||
              "Apple speech recognition timed out. Please restart voice input.",
            "recognition-timeout",
          ),
        this.speech.finalTimeout || 8000,
      );
    }
  }
  transcript() {
    return this.parts
      .map((p) => p.text)
      .filter(Boolean)
      .join(" ")
      .trim();
  }
  speculatable(text, partial = false) {
    if (!text || (partial && !enoughPartial(text))) return false;
    return (
      this.traceSource === "system" ||
      !this.parts.some((part) => spokenControl.test(part.text))
    );
  }
  metricsFor(group, extra = {}) {
    const now = performance.now();
    const end = group.end ?? now;
    return {
      ...(group.interactionTrace && {
        interactionTrace: group.interactionTrace,
      }),
      start: group.start,
      end,
      clockSession: require("./system-clock").clockSession,
      reportedAt: now,
      ...(Number.isFinite(group.end) && { speechEndAt: group.end }),
      ...(Number.isFinite(group.firstCaption) && {
        firstCaptionAt: group.firstCaption,
      }),
      ...(Number.isFinite(group.final) && { finalAt: group.final }),
      segments: this.parts.length,
      speechMs: end - group.start,
      endpointMs: group.endpointMs ?? 0,
      onsetMs: group.onsetMs,
      firstCaptionMs: (group.firstCaption ?? group.final ?? now) - group.start,
      finalMs: group.final ? Math.max(0, group.final - group.end) : 0,
      mergeMs: group.final ? Math.max(0, now - group.final) : 0,
      totalMs: now - group.start,
      source: this.speech.source || "macos",
      audioQueueMs: group.audioQueueMs || 0,
      ...extra,
    };
  }
  emitSpeculation(text, metrics, partial = false) {
    if (
      !this.cb.speculate ||
      !this.group ||
      !text ||
      sameSpeech(this.group.speculatedText, text) ||
      !this.speculatable(text, partial)
    )
      return false;
    this.group.speculated = true;
    this.group.speculatedText = text;
    this.cb.speculate(text, metrics);
    return true;
  }
  schedulePartialSpeculation(text) {
    clearTimeout(this.specTimer);
    this.specTimer = null;
    const wait = Number(this.cb.partialSpeculateMs?.());
    if (
      !this.cb.speculate ||
      !Number.isFinite(wait) ||
      wait <= 0 ||
      !text ||
      sameSpeech(this.group.speculatedText, text) ||
      !this.speculatable(text, true)
    )
      return;
    const generation = this.generation;
    this.specTimer = setTimeout(() => {
      this.specTimer = null;
      if (
        this.closed ||
        generation !== this.generation ||
        !this.group ||
        this.group.final ||
        this.transcript() !== text
      )
        return;
      this.emitSpeculation(
        text,
        this.metricsFor(this.group, { partial: true }),
        true,
      );
    }, wait);
  }
  receive(event) {
    if (this.closed) return;
    if (event.type === "error")
      return this.fail(event.message, {
        reason: "recognition-failed",
        details: event.details,
        ...this.snapshot(),
      });
    if (
      !["partial", "final"].includes(event.type) ||
      typeof event.text !== "string"
    )
      return;
    const part = this.parts.find((p) => p.id === event.id);
    if (!part || part.done || !part.started) return;
    const previousChars = part.text.length;
    part.text = event.text.slice(0, 8000).trim();
    if (part.text) this.group.firstCaption ??= performance.now();
    const text = this.parts
      .map((p) => p.text)
      .filter(Boolean)
      .join(" ");
    this.cb.caption(text);
    if (event.type === "final") {
      if (!part.text && !part.ended) {
        this.emptyRetryCount = Math.min(4, this.emptyRetryCount + 1);
        const base = this.traceSource === "system" ? 500 : 250;
        const limit = this.traceSource === "system" ? 2000 : 1000;
        this.retryAt =
          this.clock() +
          Math.min(limit, base * 2 ** (this.emptyRetryCount - 1));
      } else {
        this.emptyRetryCount = 0;
        this.retryAt = 0;
      }
      // An empty final retracts its partial; it must never become a command.
      // Preserve a text-free receipt even if continuous playback starts the
      // next segment before the whole utterance can settle.
      this.cb.segment?.({
        ...this.snapshot(),
        state: part.text ? "completed" : "skipped",
        ...(part.text ? {} : { reason: "no-transcript" }),
        hasCaption: !!part.text,
        captionChars: part.text.length,
        previousChars,
        count: this.parts.length,
        details: event.details,
      });
      clearTimeout(this.specTimer);
      this.specTimer = null;
      if (
        this.group.speculatedText &&
        !sameSpeech(this.group.speculatedText, text)
      )
        this.cb.abortSpeculate?.();
      clearTimeout(part.timer);
      part.done = true;
      if (part.pcm.length) {
        const following = this.parts[this.parts.indexOf(part) + 1];
        if (following) following.pcm.unshift(...part.pcm);
        else this.roll.unshift(...part.pcm);
        part.pcm = [];
      }
      if (!part.ended) {
        part.ended = true;
        this.active = false;
        this.group.end = performance.now();
        this.group.endpointMs = this.quiet * 32;
        this.cb.endpoint?.();
      }
      this.group.final = performance.now();
      try {
        this.pump();
      } catch (error) {
        this.fail(error.message);
      }
    } else if (text !== this.partialText) {
      this.partialText = text;
      if (
        this.group.speculatedText &&
        !sameSpeech(this.group.speculatedText, text)
      )
        this.cb.abortSpeculate?.();
      this.schedulePartialSpeculation(text);
    }
  }
  flush() {
    if (
      this.closed ||
      this.active ||
      !this.parts.length ||
      this.parts.some((p) => !p.done)
    )
      return;
    clearTimeout(this.mergeTimer);
    const transcript = this.transcript();
    // Choose the same control text for endpointing and final dispatch: a
    // separate stop must not inherit the earlier command's continuation wait.
    // Played system audio is quoted content, never a microphone command.
    const stop =
      this.traceSource === "voice" &&
      this.parts.find((part) => spokenControl.test(part.text));
    // There is no sentence to merge when every final is empty. Waiting for
    // silence here lets media repeatedly reopen the same group, swallowing
    // its completion indefinitely and leaving duck/identity state attached
    // to old noise. Retire it now; continue listening on the next PCM chunk.
    const remaining = !transcript
      ? 0
      : Math.max(
          (this.cb.mergeMs ?? 230) - (performance.now() - this.group.end),
          require("./turn-endpoint").remainingMs(
            () => this.group.settleMs,
            transcript,
            this.group,
            this.quiet,
            performance.now(),
          ),
          require("./turn-endpoint").remainingMs(
            this.cb.turnSettleMs,
            stop ? stop.text : transcript,
            this.group,
            this.quiet,
            performance.now(),
          ),
        );
    // A one-frame speech tail may be followed by more words after a short
    // pause. Bound that wait: if the source stops entirely, this timer must
    // not keep rescheduling forever.
    const awaitingTail =
      !!transcript &&
      this.on === 1 &&
      performance.now() - (this.group.final ?? 0) < 2000;
    if (remaining > 0 || awaitingTail) {
      // The transcript is already final, only the pause window is still open.
      // Start the model request now so a short pause overlaps the round trip.
      // If the user continues speaking, main discards this request.
      if (this.cb.speculate && this.on !== 1)
        this.emitSpeculation(this.transcript(), this.metricsFor(this.group));
      this.mergeTimer = setTimeout(() => this.flush(), Math.max(35, remaining));
      return;
    }
    const text = stop ? stop.text : transcript;
    const g = this.group;
    const metrics = this.metricsFor(g);
    const { roll, on, quiet } = this;
    this.reset();
    Object.assign(this, { roll, on, quiet });
    if (text) this.cb.final(text, metrics);
    else {
      // An empty recognizer result is a completed segment, not a transcript
      // and never an executable instruction. Passive audio needs this receipt
      // to distinguish silence/no words from a recognizer that never finishes.
      this.cb.empty?.(metrics);
      this.cb.status?.(this.tr("No clear transcript. Please repeat."));
    }
  }
}
module.exports = { NativeDictation };
