const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const { Worker } = require("node:worker_threads");

async function verify(
  appRoot = path.resolve(__dirname, "../app"),
  root = path.resolve(__dirname, "../assets/local-voice"),
) {
  const requireApp = createRequire(path.join(appRoot, "local-voice.js"));
  const { LocalSpeech } = requireApp("./local-voice");
  const sherpa = requireApp("sherpa-onnx-node");
  const worker = new Worker(path.join(appRoot, "local-voice-worker.js"), {
    workerData: { mode: "tts", root },
  });
  let speech;
  const started = performance.now();
  const timeout = setTimeout(() => {
    console.error("Voice engine verification timed out");
    process.exit(1);
  }, 120000);
  try {
    const audio = await new Promise((resolve, reject) => {
      worker.on("error", reject);
      worker.on("exit", (code) => {
        if (code) reject(Error("TTS worker exited"));
      });
      worker.on("message", (event) => {
        if (event.type === "error") reject(Error("TTS failed"));
        if (event.type === "ready")
          worker.postMessage({
            type: "say",
            id: 1,
            text: "请问，保存到桌面还是下载文件夹？",
          });
        if (event.type === "audio") resolve(event);
      });
    });
    assert.equal(audio.sampleRate, 24000);
    assert(audio.samples.length > 24000);
    assert(audio.samples.some((s) => Math.abs(s) > 0.05));
    const ttsMs = Math.round(performance.now() - started);
    speech = new LocalSpeech(root);
    await speech.ready;
    async function recognize(samples, sampleRate, id) {
      if (sampleRate !== 24000)
        samples = new sherpa.LinearResampler(sampleRate, 24000).flush(samples);
      let wake;
      const partials = [];
      const final = new Promise((resolve, reject) => {
        speech.onEvent = (event) => {
          if (event.type === "error") reject(Error(event.message));
          if (event.type === "partial") partials.push(event.text);
          if (event.type === "final") resolve(event.text);
        };
      });
      speech.onWritable = () => wake?.();
      speech.begin(id);
      for (let offset = 0; offset < samples.length; offset += 480) {
        const chunk = Buffer.alloc(960);
        for (let i = 0; i < Math.min(480, samples.length - offset); i++)
          chunk.writeInt16LE(
            Math.round(Math.max(-1, Math.min(1, samples[offset + i])) * 32767),
            i * 2,
          );
        while (!speech.audio(id, chunk))
          await new Promise((resolve) => {
            wake = resolve;
          });
      }
      speech.end(id);
      const text = await final;
      assert(
        partials.length >= 2,
        "Streaming recognition must produce intermediate captions",
      );
      assert(text.length >= 4, "Recognition must contain useful text");
      return { text, partials: partials.length };
    }
    const roundtrip = await recognize(audio.samples, audio.sampleRate, 1);
    assert.match(roundtrip.text, /保存到桌面还是下载文件夹/);
    const human = sherpa.readWave(
      path.join(root, "asr/test_wavs/0.wav"),
      false,
    );
    const fixture = await recognize(human.samples, human.sampleRate, 2);
    console.log(
      JSON.stringify({
        platform: process.platform,
        arch: process.arch,
        ttsMs,
        audioSeconds: audio.samples.length / audio.sampleRate,
        roundtrip,
        fixture,
        totalMs: Math.round(performance.now() - started),
      }),
    );
  } finally {
    clearTimeout(timeout);
    speech?.close();
    await worker.terminate();
  }
}
if (require.main === module)
  verify(...process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
module.exports = { verify };
