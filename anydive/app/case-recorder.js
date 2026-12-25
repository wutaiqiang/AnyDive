(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveCaseRecorder = api;
})(globalThis, function () {
  function mimeType(MediaRecorder) {
    for (const type of [
      "video/mp4;codecs=avc1.420033,mp4a.40.2",
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ])
      if (MediaRecorder.isTypeSupported(type)) return type;
    throw Error("This runtime has no supported screen recording encoder.");
  }
  class Recorder {
    constructor({
      invoke,
      mediaDevices,
      MediaRecorder,
      AudioContext,
      MediaStream,
      state = () => {},
      subscribeAssistant,
    }) {
      Object.assign(this, {
        invoke,
        mediaDevices,
        MediaRecorder,
        AudioContext,
        MediaStream,
        state,
        subscribeAssistant,
      });
      this.phase = "idle";
    }
    report(extra = {}) {
      this.state({
        phase: this.phase,
        ...this.run?.audio,
        ...this.run?.quality,
        startedAt: this.run?.started,
        mime: this.run?.mime,
        ...extra,
      });
    }
    async start() {
      if (!["idle", "saved", "failed"].includes(this.phase)) return;
      const run = (this.run = {
        cancelled: false,
        tracks: [],
        chain: Promise.resolve(),
        sequence: 0,
        pendingBytes: 0,
      });
      this.phase = "preparing";
      this.report();
      try {
        run.mime = mimeType(this.MediaRecorder);
        const handle = await this.invoke("caseRecording", {
          action: "start",
          mime: run.mime,
        });
        run.id = handle.id;
        if (run.cancelled) throw Error("Recording cancelled.");
        // macOS/Electron may supply an already-ended loopback track. Never
        // equate the existence of a track with working system audio.
        const capture = captureSize(handle.captureWidth, handle.captureHeight);
        const videoConstraints = {
          frameRate: { ideal: 30, max: 30 },
          width: { ideal: capture.width, max: capture.width },
          height: { ideal: capture.height, max: capture.height },
          cursor: "always",
        };
        let screen;
        try {
          screen = await this.mediaDevices.getDisplayMedia({
            video: videoConstraints,
            audio: handle.nativeAudio !== true,
          });
        } catch {
          if (run.cancelled) throw Error("Recording cancelled.");
          screen = await this.mediaDevices.getDisplayMedia({
            video: videoConstraints,
            audio: false,
          });
        }
        run.tracks.push(...screen.getTracks());
        if (run.cancelled) throw Error("Recording cancelled.");
        const video = screen.getVideoTracks()[0];
        if (!video || video.readyState === "ended")
          throw Error("No screen video track.");
        let mic;
        try {
          mic = await this.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              channelCount: 1,
            },
          });
        } catch {
          /* Record without mic only with a visible warning. */
        }
        if (mic) run.tracks.push(...mic.getTracks());
        if (run.cancelled) throw Error("Recording cancelled.");
        // Native recording excludes our app; mixing it with the dedicated
        // Andy tap cannot record narration twice. Never add Electron loopback
        // as well as native PCM.
        const system = handle.nativeAudio
          ? []
          : screen
              .getAudioTracks()
              .filter((track) => track.readyState === "live");
        const microphone =
          mic
            ?.getAudioTracks()
            .filter((track) => track.readyState === "live") || [];
        run.audio = {
          systemAudio: system.length > 0,
          microphone: microphone.length > 0,
          assistantAudio: false,
          systemSignal: false,
          systemAudioState: handle.nativeAudio
            ? "waiting"
            : system.length
              ? "capturing"
              : "missing",
        };
        const audioTracks = [...system, ...microphone];
        const tracks = [video];
        {
          const context = (run.context = new this.AudioContext());
          const mix = (run.mix = context.createMediaStreamDestination());
          run.sources = audioTracks.map((track) => {
            const source = context.createMediaStreamSource(
              new this.MediaStream([track]),
            );
            source.connect(mix);
            return source;
          });
          if (this.subscribeAssistant) {
            run.unsubscribeAssistant = this.subscribeAssistant((stream) => {
              if (run.released) return;
              run.assistantSource?.disconnect();
              run.assistantSource = null;
              if (stream) {
                try {
                  run.assistantSource = context.createMediaStreamSource(stream);
                  run.assistantSource.connect(mix);
                  run.audio.assistantAudio = true;
                } catch {
                  run.audio.assistantAudio = false;
                  this.report();
                }
              }
            });
            // A tap is installed even before the first reply. No microphone
            // or loudspeaker loopback is required to record Andy.
            run.audio.assistantAudio = true;
          }
          await context.resume();
          tracks.push(...mix.stream.getAudioTracks());
        }
        if (run.cancelled) throw Error("Recording cancelled.");
        if (video.readyState === "ended")
          throw Error("Screen sharing ended before recording began.");
        const settings = video.getSettings?.() || {};
        run.quality = {
          width: settings.width || 0,
          height: settings.height || 0,
          frameRate: settings.frameRate || 0,
          videoBitsPerSecond: videoBitrate(
            settings.width || capture.width,
            settings.height || capture.height,
          ),
        };
        const recorder = (run.recorder = new this.MediaRecorder(
          new this.MediaStream(tracks),
          {
            mimeType: run.mime,
            videoBitsPerSecond: run.quality.videoBitsPerSecond,
            audioBitsPerSecond: 192000,
          },
        ));
        if (handle.nativeAudio) {
          try {
            const status = await this.invoke("caseRecording", {
              action: "audioStart",
              id: run.id,
            });
            run.audio.systemAudioState = status.state;
          } catch {
            run.audio.systemAudioState = "missing";
          }
          if (run.cancelled) throw Error("Recording cancelled.");
        }
        run.stopped = new Promise((resolve) => {
          run.resolveStopped = resolve;
        });
        recorder.ondataavailable = (event) => {
          if (this.run !== run || run.released || !event.data?.size) return;
          run.pendingBytes += event.data.size;
          if (run.pendingBytes > 32 * 1024 * 1024) {
            run.failure = Error("Recording disk writes fell behind.");
            void this.stop();
            return;
          }
          const sequence = run.sequence++;
          run.chain = run.chain.then(async () => {
            if (run.failure) return;
            try {
              const data = await event.data.arrayBuffer();
              await this.invoke("caseRecordingChunk", {
                id: run.id,
                sequence,
                data,
              });
            } catch (error) {
              run.failure = error;
              queueMicrotask(() => void this.stop());
            } finally {
              run.pendingBytes -= event.data.size;
            }
          });
        };
        recorder.onstop = () => {
          run.ended = Date.now();
          run.resolveStopped();
        };
        recorder.onerror = () => {
          if (this.run !== run || run.released) return;
          run.failure = Error("Screen encoder failed.");
          void this.stop();
        };
        video.onended = () => {
          if (this.run === run && !run.released) void this.stop();
        };
        for (const track of audioTracks)
          track.onended = () => {
            if (system.includes(track)) run.audio.systemAudio = false;
            if (microphone.includes(track)) run.audio.microphone = false;
            this.report({ ...run.audio });
          };
        recorder.start(1000);
        run.started = Date.now();
        if (handle.nativeAudio) void this.pollNativeAudio(run);
        run.timer = setTimeout(
          () => void this.stop(),
          handle.maxDurationMs || 900000,
        );
        this.phase = "recording";
        this.report({ ...run.audio, startedAt: run.started, mime: run.mime });
      } catch (error) {
        await this.fail(run, error);
      }
    }
    async pollNativeAudio(run) {
      if (this.run !== run || run.released || run.cancelled) return;
      try {
        const result = await this.invoke("caseRecording", {
          action: "audioRead",
          id: run.id,
        });
        if (this.run !== run || run.released || run.cancelled) return;
        run.audio.systemAudio = result.state === "capturing";
        run.audio.systemAudioState = result.state;
        run.audio.systemSignal ||= result.signal === true;
        run.audio.audioDropped = result.dropped || 0;
        // Schedule a bounded live tail. Backlogged packets are dropped, never
        // replayed seconds late over newer video after a UI stall.
        const packets = [];
        let remaining = 5760; // At most 240 ms, even after a renderer stall.
        for (const packet of (result.packets || []).slice().reverse()) {
          if (
            !(packet.pcm instanceof Int16Array) ||
            !Number.isFinite(packet.start)
          )
            continue;
          const count = Math.min(remaining, packet.pcm.length, 4800);
          if (!count) break;
          const offset = packet.pcm.length - count;
          packets.unshift({
            start: packet.start + offset / 24,
            pcm: packet.pcm.slice(offset),
          });
          remaining -= count;
        }
        for (const packet of packets) this.nativePacket(run, packet);
        if (result.state !== run.lastAudioState) {
          run.lastAudioState = result.state;
          this.report();
        }
      } catch {
        if (run.released) return;
        run.audio.systemAudio = false;
        run.audio.systemAudioState = "missing";
        this.report();
      }
      if (!run.released && !run.cancelled)
        run.audioTimer = setTimeout(() => void this.pollNativeAudio(run), 40);
    }
    nativePacket(run, { start, pcm } = {}) {
      if (
        !Number.isFinite(start) ||
        !(pcm instanceof Int16Array) ||
        !pcm.length ||
        pcm.length > 4800
      )
        return;
      const context = run.context,
        now = context.currentTime;
      if (
        !Number.isFinite(run.audioOrigin) ||
        Math.abs(run.audioOrigin + start / 1000 - now) > 0.3
      )
        run.audioOrigin = now + 0.06 - start / 1000;
      const when = Math.max(now, run.audioOrigin + start / 1000);
      const buffer = context.createBuffer(1, pcm.length, 24000);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) data[i] = pcm[i] / 32768;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(run.mix);
      run.pcmSources ??= new Set();
      run.pcmSources.add(source);
      source.onended = () => {
        run.pcmSources.delete(source);
        source.disconnect();
      };
      source.start(when);
    }
    stop() {
      const run = this.run;
      if (!run || ["saved", "idle", "failed"].includes(this.phase))
        return Promise.resolve();
      if (run.stopping) return run.stopping;
      run.cancelled = true;
      if (!run.recorder) {
        this.phase = "stopping";
        this.report();
        return Promise.resolve();
      }
      this.phase = "saving";
      this.report();
      run.stopping = (async () => {
        clearTimeout(run.timer);
        try {
          if (run.recorder.state !== "inactive") run.recorder.stop();
          let timer;
          try {
            await Promise.race([
              run.stopped,
              new Promise((_, reject) => {
                timer = setTimeout(
                  () => reject(Error("Recorder stop timed out.")),
                  10000,
                );
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
          this.release(run);
          await run.chain;
          if (run.failure) throw run.failure;
          const result = await this.invoke("caseRecording", {
            action: "finish",
            id: run.id,
            sequence: run.sequence,
            durationMs: Math.max(0, (run.ended || Date.now()) - run.started),
            ...run.audio,
            ...run.quality,
          });
          this.phase = "saved";
          this.report({ ...result, ...run.audio });
        } catch (error) {
          await this.fail(run, error);
        } finally {
          this.release(run);
        }
      })();
      return run.stopping;
    }
    release(run) {
      if (run.released) return;
      run.released = true;
      clearTimeout(run.timer);
      clearTimeout(run.audioTimer);
      run.unsubscribeAssistant?.();
      run.assistantSource?.disconnect();
      for (const source of run.pcmSources || []) {
        source.onended = null;
        try {
          source.stop();
        } catch {}
        source.disconnect();
      }
      if (run.recorder) {
        run.recorder.ondataavailable =
          run.recorder.onerror =
          run.recorder.onstop =
            null;
        if (run.recorder.state !== "inactive") {
          try {
            run.recorder.stop();
          } catch {
            /* Already failed encoder. */
          }
        }
      }
      for (const track of run.tracks) {
        track.onended = null;
        track.stop();
      }
      for (const source of run.sources || []) source.disconnect();
      void run.context?.close().catch(() => {});
    }
    async fail(run, error) {
      this.release(run);
      let partial;
      if (run.id) {
        try {
          partial = (
            await this.invoke("caseRecording", { action: "abort", id: run.id })
          ).partial;
        } catch {}
      }
      this.phase = "failed";
      this.report({ error: error?.message || "Recording failed.", partial });
    }
  }
  function captureSize(width = 3840, height = 2160) {
    if (!(width > 0 && height > 0)) {
      width = 3840;
      height = 2160;
    }
    const scale = Math.min(
      1,
      3840 / Math.max(width, height),
      2160 / Math.min(width, height),
    );
    return {
      width: Math.max(2, Math.floor((width * scale) / 2) * 2),
      height: Math.max(2, Math.floor((height * scale) / 2) * 2),
    };
  }
  function videoBitrate(width, height) {
    return Math.round(
      Math.max(12_000_000, Math.min(32_000_000, width * height * 30 * 0.12)),
    );
  }
  return { Recorder, mimeType, captureSize, videoBitrate };
});
