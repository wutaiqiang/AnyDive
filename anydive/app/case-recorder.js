(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveCaseRecorder = api;
})(globalThis, function () {
  function mimeType(MediaRecorder) {
    for (const type of [
      "video/mp4;codecs=avc1.42001E,mp4a.40.2",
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
    }) {
      Object.assign(this, {
        invoke,
        mediaDevices,
        MediaRecorder,
        AudioContext,
        MediaStream,
        state,
      });
      this.phase = "idle";
    }
    report(extra = {}) {
      this.state({
        phase: this.phase,
        ...this.run?.audio,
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
        let screen;
        try {
          screen = await this.mediaDevices.getDisplayMedia({
            video: {
              frameRate: 30,
              width: { max: 1920 },
              height: { max: 1080 },
              cursor: "always",
            },
            audio: true,
          });
        } catch {
          if (run.cancelled) throw Error("Recording cancelled.");
          screen = await this.mediaDevices.getDisplayMedia({
            video: {
              frameRate: 30,
              width: { max: 1920 },
              height: { max: 1080 },
              cursor: "always",
            },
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
        const system = screen
          .getAudioTracks()
          .filter((track) => track.readyState === "live");
        const microphone =
          mic
            ?.getAudioTracks()
            .filter((track) => track.readyState === "live") || [];
        run.audio = {
          systemAudio: system.length > 0,
          microphone: microphone.length > 0,
        };
        const audioTracks = [...system, ...microphone];
        const tracks = [video];
        if (audioTracks.length) {
          const context = (run.context = new this.AudioContext());
          const mix = context.createMediaStreamDestination();
          run.sources = audioTracks.map((track) => {
            const source = context.createMediaStreamSource(
              new this.MediaStream([track]),
            );
            source.connect(mix);
            return source;
          });
          await context.resume();
          tracks.push(...mix.stream.getAudioTracks());
        }
        if (run.cancelled) throw Error("Recording cancelled.");
        if (video.readyState === "ended")
          throw Error("Screen sharing ended before recording began.");
        const recorder = (run.recorder = new this.MediaRecorder(
          new this.MediaStream(tracks),
          { mimeType: run.mime, videoBitsPerSecond: 6_000_000 },
        ));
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
  return { Recorder, mimeType };
});
