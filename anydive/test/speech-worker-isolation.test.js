const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Silero } = require("../app/silero");
const { VoiceprintWorker } = require("../app/voiceprint-worker");

test("VAD worker resets in order, owns its PCM copy and rejects pending work on shutdown", async () => {
  class FakeWorker extends EventEmitter {
    messages = [];
    postMessage(v) {
      this.messages.push(v);
    }
    async terminate() {}
  }
  const worker = new FakeWorker(),
    vad = new Silero(worker);
  worker.emit("message", { ready: true });
  await vad.ready;
  const bytes = Buffer.alloc(960, 1);
  const pending = vad.score(bytes);
  bytes.fill(0);
  vad.reset();
  assert.equal(worker.messages[0].samples[0], 1);
  assert.equal(worker.messages[1].reset, true);
  const rejection = assert.rejects(pending, /closed/);
  await vad.close();
  await rejection;
  worker.emit("message", { id: 1, probability: 1 });
  assert.equal(vad.pending.size, 0);
});

test("real identity model computes finite embeddings outside the main event loop", async (t) => {
  const model = new VoiceprintWorker();
  t.after(() => model.close());
  const samples = new Float32Array(24000);
  for (let i = 0; i < samples.length; i++)
    samples[i] = 0.2 * Math.sin((2 * Math.PI * 220 * i) / 24000);
  const result = await model.embedWindowed(samples, 24000);
  assert.equal(result.length, 192);
  assert([...result].every(Number.isFinite));
  assert(samples[100] !== 0, "source PCM was not detached");
  const pcm = Int16Array.from(samples, (sample) => Math.round(sample * 32768));
  const fromEnrollment = await model.embedWindowed(pcm, 24000);
  assert.equal(fromEnrollment.length, 192);
  assert([...fromEnrollment].every(Number.isFinite));
  // Compare identical PCM, not an unquantized tone against its quantization
  // noise (which changes log-mel features disproportionately near silence).
  const fromNormalizedPcm = await model.embedWindowed(
    Float32Array.from(pcm, (sample) => sample / 32768),
    24000,
  );
  assert(
    require("../app/voiceprint").cosine(fromNormalizedPcm, fromEnrollment) >
      0.999999,
  );
  assert(pcm[100] !== 0, "enrollment recording was not detached");
});
