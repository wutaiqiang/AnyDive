const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const { decodeWave, speechRate, synthesize } = require("../app/mac-narration");
const { Narrator } = require("../app/narrator");

function wave() {
  const data = Buffer.alloc(44 + 4800);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(24000, 24);
  data.writeUInt32LE(48000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(4800, 40);
  data.writeInt16LE(16384, 44);
  data.writeInt16LE(-16384, 46);
  return data;
}
function fixture() {
  const calls = [];
  const spawn = (file, args) => {
    const child = new EventEmitter();
    const call = { file, args, output: args[args.indexOf("-o") + 1], child };
    calls.push(call);
    child.stdin = new EventEmitter();
    child.kill = () => {
      call.killed = true;
      queueMicrotask(() => child.emit("close", 1));
    };
    child.stdin.end = (text) => {
      call.text = text;
      fs.writeFileSync(call.output, wave(), { mode: 0o600 });
      queueMicrotask(() => child.emit("close", 0));
    };
    return child;
  };
  return { calls, spawn };
}

test("Mac system synthesis produces private PCM audio at the selected rate without putting words in argv", async () => {
  const f = fixture();
  const text = "你好 ' \" & [[slnc 3000]] test";
  const audio = await synthesize(
    text,
    1.5,
    new AbortController().signal,
    f.spawn,
  );
  assert.equal(audio.sampleRate, 24000);
  assert.equal(audio.samples[0], 0.5);
  assert.equal(audio.samples[1], -0.5);
  assert.equal(f.calls[0].file, "/usr/bin/say");
  assert.equal(f.calls[0].args.at(-1), "263");
  assert(!f.calls[0].args.join(" ").includes("你好"));
  assert(!f.calls[0].text.includes("[["));
  assert.equal(fs.existsSync(f.calls[0].output), false);
});

test("invalid system audio and invalid speed preferences cannot reach playback", () => {
  assert.throws(() => decodeWave(Buffer.alloc(44)), /Invalid/);
  const invalid = wave();
  invalid.writeUInt32LE(900000, 40);
  assert.throws(() => decodeWave(invalid), /Invalid/);
  assert.equal(speechRate(undefined), 1.25);
  assert.equal(speechRate(NaN), 1.25);
  assert.equal(speechRate(99), 2);
  assert.equal(speechRate(-1), 0.75);
});

test("speaking during system narration aborts playback and all prefetched sentences", async () => {
  const f = fixture();
  let played;
  const started = new Promise((resolve) => {
    played = resolve;
  });
  let count = 0;
  const narrator = new Narrator(
    f.spawn,
    "darwin",
    (audio, signal) =>
      new Promise((resolve, reject) => {
        count++;
        played();
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  const reading = narrator.say("第一段。".repeat(60), 1.25);
  await started;
  assert.equal(narrator.speaking, true);
  assert.equal(narrator.blocksMicrophone, false);
  narrator.stop();
  await reading;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(count, 1);
  assert.equal(narrator.speaking, false);
  assert(f.calls.every((call) => !fs.existsSync(call.output)));
});
