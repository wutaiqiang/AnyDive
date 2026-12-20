const { Worker } = require("node:worker_threads");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { modelDirectory } = require("./local-voice");

function sentences(text) {
  return (
    text
      .slice(0, 3000)
      .replace(/[\[\]]/g, " ")
      .match(/[^。！？.!?\n]+[。！？.!?\n]*/gu) || []
  )
    .flatMap((sentence) => sentence.match(/.{1,220}/gu) || [])
    .filter((sentence) => sentence.trim());
}
function wave(samples, sampleRate) {
  const data = Buffer.alloc(44 + samples.length * 2);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(sampleRate, 24);
  data.writeUInt32LE(sampleRate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++)
    data.writeInt16LE(
      Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767),
      44 + i * 2,
    );
  return data;
}
class LocalNarrator {
  constructor(
    spawn = require("node:child_process").spawn,
    root = modelDirectory(),
    playback,
  ) {
    this.spawn = spawn;
    this.root = root;
    this.playback = playback;
    this.sequence = 0;
  }
  get speaking() {
    return !!this.run;
  }
  stop() {
    if (!this.run) return;
    this.run.abort();
    clearTimeout(this.readyTimer);
    this.run = null;
    this.child?.kill();
    this.child = null;
    void this.worker?.terminate();
    this.worker = null;
    this.reject?.(new DOMException("Narration stopped", "AbortError"));
  }
  open() {
    if (this.worker) return Promise.resolve();
    const worker = (this.worker = new Worker(
      path.join(__dirname, "local-voice-worker.js"),
      { workerData: { mode: "tts", root: this.root } },
    ));
    worker.unref();
    return new Promise((resolve, reject) => {
      this.reject = reject;
      const timeout = (this.readyTimer = setTimeout(() => fail(), 60000));
      const fail = () => {
        if (this.worker !== worker) return;
        clearTimeout(timeout);
        this.reject?.(Error("Offline voice engine failed."));
        if (this.worker === worker) this.worker = null;
        void worker.terminate();
      };
      worker.on("error", fail);
      worker.on("exit", () => {
        if (this.worker === worker) fail();
      });
      worker.on("message", (event) => {
        if (this.worker !== worker) return;
        if (event.type === "ready") {
          clearTimeout(timeout);
          resolve();
        } else if (event.type === "error") fail();
        else if (event.type === "audio" && event.id === this.sequence)
          this.resolve?.(event);
      });
    });
  }
  async say(text) {
    this.stop();
    const run = (this.run = new AbortController());
    let directory;
    try {
      await this.open();
      run.signal.throwIfAborted();
      if (!this.playback) {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), "anydive-speech-"));
        await fs.chmod(directory, 0o700);
      }
      for (const sentence of sentences(text)) {
        run.signal.throwIfAborted();
        const audio = await new Promise((resolve, reject) => {
          this.resolve = resolve;
          this.reject = reject;
          this.worker.postMessage({
            type: "say",
            id: ++this.sequence,
            text: sentence,
          });
        });
        run.signal.throwIfAborted();
        if (this.playback) {
          await this.playback(audio, run.signal);
          continue;
        }
        const file = path.join(directory, "reply.wav");
        await fs.writeFile(file, wave(audio.samples, audio.sampleRate), {
          mode: 0o600,
        });
        run.signal.throwIfAborted();
        await new Promise((resolve, reject) => {
          this.reject = reject;
          const child = (this.child = this.spawn("/usr/bin/afplay", [file], {
            stdio: "ignore",
          }));
          child.once("error", reject);
          child.once("exit", (code) =>
            code === 0 || run.signal.aborted
              ? resolve()
              : reject(Error("Audio playback failed.")),
          );
        });
        if (this.run === run) this.child = null;
      }
    } catch (error) {
      if (!run.signal.aborted) {
        this.stop();
        throw error;
      }
    } finally {
      if (this.run === run) this.run = null;
      if (directory) await fs.rm(directory, { recursive: true, force: true });
    }
  }
}
module.exports = { LocalNarrator, sentences, wave };
