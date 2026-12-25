const test = require("node:test");
const assert = require("node:assert/strict");
const { ResidentNarration } = require("../app/mac-native-narration");
const voice = { name: "fixture", locale: "zh-CN" };
function fixture() {
  const calls = [];
  let ready = false,
    latest;
  const native = {
    begin(id, json) {
      latest = id;
      calls.push(["begin", id, JSON.parse(json)]);
      return true;
    },
    read(id, buffer) {
      if (!ready || id !== latest) return 0;
      buffer.writeUInt32LE(24000, 0);
      buffer.writeUInt32LE(2, 4);
      buffer.writeFloatLE(0.25, 8);
      buffer.writeFloatLE(-0.25, 12);
      return 16;
    },
    cancel(id) {
      calls.push(["cancel", id]);
    },
    close() {
      calls.push(["close"]);
    },
  };
  const engine = new ResidentNarration(native, {
    intervalMs: 1,
    timeoutMs: 100,
  });
  return {
    engine,
    native,
    calls,
    ready: () => {
      ready = true;
    },
  };
}
test("resident engine reuses its bridge, returns owned PCM, and has no idle poll", async () => {
  const f = fixture();
  f.ready();
  const a = await f.engine.synthesize(
    "第一句",
    1,
    new AbortController().signal,
    voice,
  );
  const b = await f.engine.synthesize(
    "第二句",
    1.25,
    new AbortController().signal,
    voice,
  );
  assert.equal(a.backend, "system-resident");
  assert.equal(a.sampleRate, 24000);
  assert.deepEqual([...a.samples], [0.25, -0.25]);
  assert.notEqual(a.samples, b.samples);
  assert.equal(f.calls.filter((x) => x[0] === "begin").length, 2);
  assert.equal(f.engine.pending, null);
  f.engine.close();
  assert.equal(f.engine.buffer, null);
});
test("foreground speech cancels silent warm-up without closing the resident engine", async () => {
  const f = fixture();
  f.engine.prewarm(voice);
  const warmId = f.calls[0][1];
  const pending = f.engine.synthesize(
    "真正的回复",
    1,
    new AbortController().signal,
    voice,
  );
  assert(f.calls.some((x) => x[0] === "cancel" && x[1] === warmId));
  assert(!f.calls.some((x) => x[0] === "close"));
  f.ready();
  await pending;
  assert.equal(f.engine.pending, null);
  f.engine.close();
});
test("warm-up is silent, bounded and does not restart for the same voice", async () => {
  const f = fixture();
  f.ready();
  f.engine.prewarm(voice);
  await new Promise((resolve) => setImmediate(resolve));
  f.engine.prewarm(voice);
  assert.equal(f.calls.filter((x) => x[0] === "begin").length, 1);
  assert.equal(f.engine.pending, null);
  f.engine.close();
});
test("cancelled results and invalid PCM never reach playback", async () => {
  const f = fixture(),
    controller = new AbortController();
  const pending = f.engine.synthesize("old", 1, controller.signal, voice);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  f.ready();
  f.native.read = (_, buffer) => {
    buffer.writeUInt32LE(24000, 0);
    buffer.writeUInt32LE(1, 4);
    buffer.writeFloatLE(NaN, 8);
    return 12;
  };
  await assert.rejects(
    f.engine.synthesize("next", 1, new AbortController().signal, voice),
    /Invalid/,
  );
  assert.equal(f.engine.pending, null);
  f.engine.close();
});
test("resident speech times out and remains available for a later turn", async () => {
  const f = fixture();
  await assert.rejects(
    f.engine.synthesize("wait", 1, new AbortController().signal, voice),
    /timed out/,
  );
  f.ready();
  await f.engine.synthesize("next", 1, new AbortController().signal, voice);
  assert.equal(f.engine.pending, null);
  f.engine.close();
});

function streamingFixture() {
  const f = fixture();
  const packets = [];
  f.native.readChunk = (_, buffer) => {
    const packet = packets.shift();
    if (packet === undefined) return 0;
    if (typeof packet === "number") return packet;
    buffer.writeUInt32LE(packet.sampleRate || 24000, 0);
    buffer.writeUInt32LE(packet.samples.length, 4);
    packet.samples.forEach((value, index) =>
      buffer.writeFloatLE(value, 8 + index * 4),
    );
    return 8 + packet.samples.length * 4;
  };
  return { ...f, packets };
}

test("PCM stream exposes its first block before native completion and drains owned ordered blocks", async (t) => {
  const f = streamingFixture();
  t.after(() => f.engine.close());
  f.packets.push({ samples: [0.25, -0.25] });
  const audio = await f.engine.stream(
    "开始",
    1,
    new AbortController().signal,
    voice,
  );
  assert(f.engine.pending); // Native job has not finished.
  const iterator = audio.chunks[Symbol.asyncIterator]();
  assert.deepEqual([...(await iterator.next()).value.samples], [0.25, -0.25]);
  f.packets.push({ samples: [0.5] }, -2);
  assert.deepEqual([...(await iterator.next()).value.samples], [0.5]);
  assert.equal((await iterator.next()).done, true);
  assert.equal(f.engine.pending, null);
});

test("stream cancellation during a native wait drops late blocks and the next turn recovers", async (t) => {
  const f = streamingFixture();
  t.after(() => f.engine.close());
  const controller = new AbortController();
  f.packets.push({ samples: [0.25] });
  const audio = await f.engine.stream("旧声音", 1, controller.signal, voice);
  const iterator = audio.chunks[Symbol.asyncIterator]();
  await iterator.next();
  const waiting = iterator.next();
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  f.packets.push({ samples: [0.5] }, -2);
  const next = await f.engine.stream(
    "新声音",
    1,
    new AbortController().signal,
    voice,
  );
  const played = [];
  for await (const chunk of next.chunks) played.push(...chunk.samples);
  assert.deepEqual(played, [0.5]);
});

test("rate changes, nonfinite PCM and empty streams fail rather than leaking invalid audio", async (t) => {
  for (const packet of [
    { samples: [NaN] },
    { samples: [0], sampleRate: 16000 },
    -1,
  ]) {
    const f = streamingFixture();
    t.after(() => f.engine.close());
    f.packets.push({ samples: [0.25] }, packet);
    const audio = await f.engine.stream(
      "声音",
      1,
      new AbortController().signal,
      voice,
    );
    const iterator = audio.chunks[Symbol.asyncIterator]();
    await iterator.next();
    await assert.rejects(iterator.next(), /Invalid/);
    assert.equal(f.engine.pending, null);
  }
  const f = streamingFixture();
  t.after(() => f.engine.close());
  f.packets.push(-2);
  await assert.rejects(
    f.engine.stream("无音频", 1, new AbortController().signal, voice),
    /Invalid/,
  );
});

test("a stalled native stream times out even after its first block", async (t) => {
  const f = streamingFixture();
  t.after(() => f.engine.close());
  f.packets.push({ samples: [0.25] });
  const audio = await f.engine.stream(
    "声音",
    1,
    new AbortController().signal,
    voice,
  );
  const iterator = audio.chunks[Symbol.asyncIterator]();
  await iterator.next();
  await assert.rejects(iterator.next(), /timed out/);
  assert.equal(f.engine.pending, null);
});
