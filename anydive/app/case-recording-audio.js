const { SystemAudio, bridge } = require("./system-audio");
// PCM stays local. A bounded queue is drained by the internal recorder only;
// neither frame payloads nor device paths go to diagnostics/uploads.
class CaseRecordingAudio {
  constructor({
    create = (options) =>
      new SystemAudio({ ...options, api: bridge({ recording: true }) }),
  } = {}) {
    this.create = create;
  }
  start(id, displayId) {
    this.stop();
    this.id = id;
    this.queue = [];
    this.samples = 0;
    this.dropped = 0;
    this.frames = 0;
    this.signal = false;
    this.state = "waiting";
    const audio = this.create({
      onAudio: (packet) => {
        if (this.id !== id) return;
        this.state = "capturing";
        this.frames++;
        this.signal ||= packet.pcm.some((v) => Math.abs(v) > 32);
        this.queue.push(packet);
        this.samples += packet.pcm.length;
        while (this.samples > 24000 && this.queue.length) {
          this.samples -= this.queue.shift().pcm.length;
          this.dropped++;
        }
      },
      onError: () => {
        if (this.id === id) this.state = "missing";
      },
      onState: (state) => {
        if (this.id === id && state === "failed") this.state = "missing";
      },
    });
    this.audio = audio;
    if (!audio.start(displayId)) this.state = "missing";
    return this.status();
  }
  status() {
    const native = this.audio?.nativeInfo?.() || {};
    if (native.failed === 1) this.state = "missing";
    return {
      state: this.state,
      frames: this.frames,
      signal: this.signal,
      dropped: this.dropped,
      nativeStage: native.stage,
      nativeCode: native.code,
    };
  }
  read(id) {
    if (!id || this.id !== id) throw Error("Stale recording audio session.");
    const packets = this.queue;
    this.queue = [];
    this.samples = 0;
    return { ...this.status(), packets };
  }
  stop() {
    this.id = null;
    this.audio?.stop();
    this.audio = null;
    this.queue = [];
    this.samples = 0;
  }
}
module.exports = { CaseRecordingAudio };
