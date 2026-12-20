const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { LocalSpeech } = require("../app/local-voice");
const { wave, sentences } = require("../app/local-narrator");
class Worker extends EventEmitter {
  messages = [];
  postMessage(message) {
    this.messages.push(message);
  }
  terminate() {
    this.terminated = true;
    return Promise.resolve();
  }
}

test("offline ASR backpressure and generation boundaries reject stale captions", async () => {
  const speech = new LocalSpeech("fixture", Worker);
  const events = [];
  speech.onEvent = (event) => events.push(event);
  speech.worker.emit("message", { type: "ready" });
  await speech.ready;
  speech.begin(1);
  for (let i = 0; i < 20; i++) assert(speech.audio(1, Buffer.alloc(960)));
  assert.equal(speech.audio(1, Buffer.alloc(960)), false);
  let writable = 0;
  speech.onWritable = () => writable++;
  speech.worker.emit("message", { type: "writable", generation: 0 });
  assert.equal(writable, 1);
  speech.cancel();
  speech.begin(2);
  speech.worker.emit("message", {
    type: "final",
    generation: 0,
    id: 1,
    text: "stale",
  });
  speech.worker.emit("message", {
    type: "partial",
    generation: 1,
    id: 2,
    text: "最新",
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].text, "最新");
  speech.close();
  assert(speech.worker.terminated);
});

test("offline speech startup errors settle and stop the worker", async () => {
  const speech = new LocalSpeech("fixture", Worker);
  const errors = [];
  speech.onEvent = (event) => errors.push(event);
  speech.worker.emit("error", Error("private path and arbitrary native text"));
  await assert.rejects(speech.ready, /Offline voice engine failed/);
  assert(speech.closed);
  assert.equal(errors.length, 1);
  assert(!JSON.stringify(errors).includes("private path"));
});

test("local TTS bounds sentence requests and writes valid mono PCM without shell interpolation", () => {
  const chunks = sentences("保存到哪里？桌面还是下载？" + "长".repeat(600));
  assert(chunks.length > 2);
  assert(chunks.every((s) => s.length <= 220));
  const wav = wave(new Float32Array([-2, 0, 2]), 24000);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt32LE(40), 6);
  assert.equal(wav.readInt16LE(44), -32767);
  assert.equal(wav.readInt16LE(48), 32767);
});
