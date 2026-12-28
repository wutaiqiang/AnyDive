// Route local speech through a local WebRTC receiver. getUserMedia's echo
// cancellation includes remote WebRTC tracks; direct WebAudio/afplay output
// does not provide that guarantee. No signaling server or ICE server is used.
class VoicePlayback {
  constructor(report, microphone) {
    this.report = report;
    this.microphone = microphone;
    this.latest = 0;
    this.outputListeners = new Set();
  }
  // A recording observes the SAME post-gain samples as playback. It neither
  // re-synthesizes text nor owns/stops the playback context or its tracks.
  subscribeOutput(listener) {
    this.outputListeners.add(listener);
    try {
      listener(this.output?.stream || null);
    } catch (error) {
      this.outputListeners.delete(listener);
      throw error;
    }
    return () => this.outputListeners.delete(listener);
  }
  publishOutput(stream) {
    for (const listener of this.outputListeners) {
      try {
        listener(stream);
      } catch {
        /* A recorder cannot break speech. */
      }
    }
  }
  async open() {
    if (this.opening) return this.opening;
    this.opening = this.connect();
    return this.opening;
  }
  async connect() {
    const context = (this.context = new AudioContext());
    const output = context.createMediaStreamDestination();
    const gain = (this.gain = context.createGain());
    gain.connect(output);
    const sender = (this.sender = new RTCPeerConnection({ iceServers: [] }));
    const receiver = (this.receiver = new RTCPeerConnection({
      iceServers: [],
    }));
    const audio = (this.audio = new Audio());
    audio.autoplay = true;
    audio.muted = true;
    this.output = output;
    this.publishOutput(output.stream);
    let connectionFailed = false;
    for (const [from, to] of [
      [sender, receiver],
      [receiver, sender],
    ]) {
      const candidates = [];
      from.onicecandidate = ({ candidate }) => {
        if (!candidate) return;
        candidates.push(candidate);
        void flush();
      };
      const flush = async () => {
        if (!to.remoteDescription) return;
        while (candidates.length) {
          try {
            await to.addIceCandidate(candidates.shift());
          } catch {
            connectionFailed = true;
          }
        }
      };
      to.onsignalingstatechange = () => void flush();
    }
    let timer;
    const connected = new Promise((resolve, reject) => {
      this.connectionReject = reject;
      timer = this.connectionTimer = setTimeout(
        () => reject(Error("Audio connection timed out")),
        7000,
      );
      receiver.ontrack = ({ streams }) => {
        audio.srcObject = streams[0];
        void audio.play().catch(reject);
      };
      receiver.onconnectionstatechange = () => {
        if (receiver.connectionState === "connected") resolve();
        if (["failed", "closed"].includes(receiver.connectionState)) {
          reject(Error("Audio connection failed"));
          if (this.receiver === receiver && this.current != null) {
            const id = this.current;
            this.close();
            this.report({ id, state: "failed", reason: "audio-connection" });
          }
        }
      };
    });
    // Attach the rejection handler before awaiting negotiation.
    connected.catch(() => {});
    try {
      for (const track of output.stream.getTracks())
        sender.addTrack(track, output.stream);
      await sender.setLocalDescription(await sender.createOffer());
      await receiver.setRemoteDescription(sender.localDescription);
      await receiver.setLocalDescription(await receiver.createAnswer());
      await sender.setRemoteDescription(receiver.localDescription);
      await connected;
      await context.resume();
      if (connectionFailed) throw Error("Audio connection failed");
    } finally {
      clearTimeout(timer);
      if (this.receiver === receiver) this.connectionReject = null;
    }
  }
  stop(pause = false) {
    if (this.audio) {
      this.audio.muted = true;
      if (pause) {
        try {
          this.audio.pause();
        } catch {}
      }
    }
    if (this.gain) this.gain.gain.value = 0;
    clearTimeout(this.endTimer);
    const streamed = this.streaming;
    this.streaming = null;
    for (const source of streamed?.sources || []) {
      source.onended = null;
      try {
        source.stop();
      } catch {}
      try {
        source.disconnect();
      } catch {}
    }
    const source = this.source;
    this.source = null;
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // The source may still be waiting for audio.play() before start().
      }
      try {
        source.disconnect();
      } catch {}
    }
  }
  async receive(value) {
    const { id } = value || {};
    if (!Number.isSafeInteger(id) || id < this.latest) return;
    if (value.stop) {
      if (id >= this.latest) {
        this.latest = id;
        this.current = null;
        this.stop(true);
        if (this.microphone()?.readyState !== "live") this.close();
      }
      return;
    }
    if (value.stream) return this.startStream(value);
    if (value.chunk !== undefined || value.end) return this.appendStream(value);
    if (!value.samples && (value.volume === 0.25 || value.volume === 1)) {
      if (id === this.current && id === this.latest) {
        this.volume = value.volume;
        if (this.gain) this.gain.gain.value = this.volume;
      }
      return;
    }
    if (id <= this.latest) return;
    this.latest = id;
    this.stop();
    this.current = id;
    this.volume = value.volume === 0.25 ? 0.25 : 1;
    let phase = "audio-connection";
    try {
      await this.open();
      if (this.current !== id) return;
      phase = "audio-buffer";
      const { samples, sampleRate } = value;
      if (
        !(samples instanceof Float32Array) ||
        !samples.length ||
        samples.length > sampleRate * 120
      )
        throw Error("Invalid speech audio");
      const buffer = this.context.createBuffer(1, samples.length, sampleRate);
      buffer.copyToChannel(samples, 0);
      const source = (this.source = this.context.createBufferSource());
      source.buffer = buffer;
      source.connect(this.gain);
      phase = "audio-output";
      const mic = this.microphone();
      const echoControlled =
        mic?.readyState === "live" &&
        mic.getSettings().echoCancellation === true;
      this.report({ id, state: "playing", echoControlled });
      this.gain.gain.value = this.volume;
      this.audio.muted = false;
      await this.audio.play();
      if (this.current !== id) return;
      source.onended = () => {
        // Allow the receiver's jitter buffer to drain before acknowledging.
        this.endTimer = setTimeout(() => {
          if (this.current !== id) return;
          this.stop();
          this.current = null;
          this.report({ id, state: "ended" });
          if (this.microphone()?.readyState !== "live") this.close();
        }, 250);
      };
      source.start();
    } catch {
      if (this.current !== id) return;
      this.close();
      this.report({ id, state: "failed", reason: phase });
    }
  }
  async startStream({ id, volume }) {
    if (id <= this.latest) return;
    this.latest = id;
    this.stop();
    this.current = id;
    this.volume = volume === 0.25 ? 0.25 : 1;
    const stream = (this.streaming = {
      sources: new Set(),
      next: 1,
      consumed: 0,
      completed: new Set(),
      ended: false,
      at: 0,
    });
    try {
      await this.open();
      if (this.current !== id || this.streaming !== stream) return;
      await this.context.resume();
      await this.audio.play();
      if (this.current !== id || this.streaming !== stream) return;
      this.report({ id, state: "ready" });
    } catch {
      if (this.current !== id) return;
      this.close();
      this.report({ id, state: "failed", reason: "audio-connection" });
    }
  }
  appendStream(value) {
    const { id, samples, sampleRate, chunk } = value;
    const stream = this.streaming;
    if (id !== this.current || !stream) return;
    const finish = () => {
      if (
        !stream.ended ||
        stream.sources.size ||
        stream.completed.size ||
        stream.consumed !== stream.next - 1
      )
        return;
      // Drain the WebRTC tail only once per reply, not once per PCM block.
      this.endTimer = setTimeout(() => {
        if (this.current !== id || this.streaming !== stream) return;
        this.stop();
        this.current = null;
        this.report({ id, state: "ended" });
        if (this.microphone()?.readyState !== "live") this.close();
      }, 250);
    };
    let audioFailure = "end-sequence";
    try {
      if (value.end) {
        if (stream.ended || value.chunks !== stream.next - 1)
          throw Error("Invalid speech end.");
        stream.ended = true;
        finish();
        return;
      }
      audioFailure = "block-sequence";
      if (stream.ended || !Number.isSafeInteger(chunk) || chunk !== stream.next)
        throw Error("Invalid speech sequence.");
      audioFailure = "block-samples";
      if (
        !(samples instanceof Float32Array) ||
        !samples.length ||
        ![16000, 22050, 24000, 44100, 48000].includes(sampleRate) ||
        samples.length > Math.ceil(sampleRate / 10) ||
        samples.some((n) => !Number.isFinite(n) || Math.abs(n) > 1.01)
      )
        throw Error("Invalid speech block.");
      audioFailure = "block-capacity";
      if (stream.sources.size + stream.completed.size >= 4)
        throw Error("Too many speech blocks.");
      audioFailure = "buffer-create";
      const buffer = this.context.createBuffer(1, samples.length, sampleRate);
      buffer.copyToChannel(samples, 0);
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.gain);
      stream.sources.add(source);
      const when = Math.max(
        this.context.currentTime + (chunk === 1 ? 0.04 : 0.005),
        stream.at,
      );
      stream.at = when + samples.length / sampleRate;
      source.onended = () => {
        if (this.current !== id || this.streaming !== stream) return;
        if (!stream.sources.delete(source)) return;
        source.disconnect();
        // Completion callbacks can be delivered out of order when the UI is
        // busy. ACK only the contiguous prefix of actually ended sources;
        // never invent a consumed block or open an unbounded playback queue.
        stream.completed.add(chunk);
        while (stream.completed.delete(stream.consumed + 1)) {
          stream.consumed++;
          this.report({ id, state: "consumed", chunk: stream.consumed });
        }
        finish();
      };
      this.gain.gain.value = this.volume;
      this.audio.muted = false;
      audioFailure = "source-output";
      source.start(when);
      stream.next++;
      if (chunk === 1) {
        const mic = this.microphone();
        this.report({
          id,
          state: "playing",
          echoControlled:
            mic?.readyState === "live" &&
            mic.getSettings().echoCancellation === true,
        });
      }
    } catch {
      if (this.current !== id) return;
      const audioContextState = this.context?.state;
      const pendingBlocks = stream.sources.size + stream.completed.size;
      this.close();
      this.report({
        id,
        state: "failed",
        reason: "audio-buffer",
        audioFailure,
        chunk,
        expectedChunk: stream.next,
        pendingBlocks,
        sampleRate,
        sampleCount: samples?.length,
        audioContextState,
      });
    }
  }
  close() {
    this.current = null;
    this.stop(true);
    this.connectionReject?.(Error("Audio connection closed"));
    this.connectionReject = null;
    clearTimeout(this.connectionTimer);
    for (const peer of [this.sender, this.receiver]) {
      if (!peer) continue;
      peer.onicecandidate =
        peer.onsignalingstatechange =
        peer.onconnectionstatechange =
        peer.ontrack =
          null;
      peer.close();
    }
    this.audio?.pause();
    if (this.audio) this.audio.srcObject = null;
    this.publishOutput(null);
    this.output?.stream.getTracks().forEach((t) => t.stop());
    this.output = null;
    void this.context?.close().catch(() => {});
    this.opening = null;
    this.context = this.gain = this.audio = null;
    this.sender = this.receiver = null;
  }
}
if (typeof module !== "undefined") module.exports = { VoicePlayback };
