const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  SAMPLE_RATE,
  EMBEDDING_DIM,
  fbank,
  l2normalize,
  cosine,
  resample,
  toFloat32,
  VoiceprintModel,
  VoiceprintStore,
} = require("../app/voiceprint");

function tone(seconds, frequency, rate = SAMPLE_RATE) {
  const samples = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < samples.length; i++)
    samples[i] = 0.25 * Math.sin((2 * Math.PI * frequency * i) / rate);
  return samples;
}

test("fbank extracts global-mean-normalized 80-bin frames", () => {
  const features = fbank(tone(1, 220));
  assert.equal(features.frames, 100);
  assert.equal(features.dim, 80);
  assert.equal(features.data.length, 100 * 80);
  for (const value of features.data) assert(Number.isFinite(value));
  for (let bin = 0; bin < 80; bin++) {
    let sum = 0;
    for (let frame = 0; frame < 100; frame++)
      sum += features.data[frame * 80 + bin];
    assert(Math.abs(sum / 100) < 1e-3);
  }
});

test("fbank rejects audio shorter than one frame", () => {
  assert.throws(() => fbank(new Float32Array(8)), /too short/i);
});

test("audio helpers convert PCM16 and resample to 16 kHz", () => {
  const pcm = Int16Array.from([-32768, 0, 16384]);
  assert.deepEqual(Array.from(toFloat32(pcm)), [-1, 0, 0.5]);
  const resampled = resample(tone(0.5, 440, 8000), 8000);
  assert.equal(resampled.length, SAMPLE_RATE / 2);
  assert(Math.abs(resampled[100]) < 1);
});

test("cosine and l2normalize work on embeddings", () => {
  const a = l2normalize(Float32Array.from([3, 4]));
  assert(Math.abs(a[0] - 0.6) < 1e-6);
  assert(Math.abs(a[1] - 0.8) < 1e-6);
  assert(Math.abs(cosine(a, a) - 1) < 1e-6);
  assert.equal(cosine(a, Float32Array.from([-0.6, -0.8])), -1);
  assert.equal(cosine(a, new Float32Array(0)), 0);
});

test("voiceprint store encrypts the template at rest and resets", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voiceprint-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "voiceprint.dat");
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from([...value].reverse().join("")),
    decryptString: (bytes) => [...bytes.toString()].reverse().join(""),
  };
  const store = new VoiceprintStore(file, storage);
  assert.deepEqual(store.status(), { enrolled: false });
  const embedding = l2normalize(
    Float32Array.from({ length: 192 }, (_, i) => i),
  );
  const saved = store.save(embedding, { durationSec: 5.04 });
  assert.equal(saved.enrolled, true);
  assert.equal(saved.durationSec, 5);
  assert.equal(fs.statSync(file).mode & 0o077, 0);
  assert(!fs.readFileSync(file, "utf8").includes("createdAt"));
  const template = store.read();
  assert.equal(template.embedding.length, EMBEDDING_DIM);
  assert(Math.abs(cosine(template.embedding, embedding) - 1) < 1e-5);
  assert.deepEqual(store.reset(), { enrolled: false });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(store.reset(), { enrolled: false });
});

test("voiceprint store requires local encryption", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voiceprint-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new VoiceprintStore(path.join(dir, "voiceprint.dat"), {
    isEncryptionAvailable: () => false,
  });
  assert.throws(
    () => store.save(new Float32Array(EMBEDDING_DIM)),
    /unavailable/i,
  );
});

test("windowed enrollment averages normalized windows", async () => {
  const model = new VoiceprintModel({ modelPath: "unused" });
  const lengths = [];
  model.embedPcm16 = async (pcm) => {
    lengths.push(pcm.length);
    const values = new Float32Array(EMBEDDING_DIM);
    values[lengths.length - 1] = 1;
    return l2normalize(values);
  };
  const embedding = await model.embedWindowed(tone(3, 300), SAMPLE_RATE, {
    windowSec: 2,
    hopSec: 1,
  });
  assert.deepEqual(lengths, [2 * SAMPLE_RATE, 2 * SAMPLE_RATE]);
  // Two orthogonal unit vectors average to 1/√2 on each axis.
  for (let i = 0; i < 2; i++)
    assert(Math.abs(embedding[i] - 1 / Math.sqrt(2)) < 1e-5);
  assert.equal(embedding[2], 0);
});

test("shipped CAM++ model embeds 16 kHz audio", async (t) => {
  const model = new VoiceprintModel();
  t.after(() => model.close());
  const embedding = await model.embed(tone(1.5, 180), SAMPLE_RATE);
  assert.equal(embedding.length, EMBEDDING_DIM);
  let norm = 0;
  for (const value of embedding) {
    assert(Number.isFinite(value));
    norm += value * value;
  }
  assert(Math.abs(Math.sqrt(norm) - 1) < 1e-4);
});

test("guest profiles are encrypted, cannot impersonate owner, and survive owner reset", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voiceprint-guests-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "profiles.dat");
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s).reverse(),
    decryptString: (b) => Buffer.from(b).reverse().toString(),
  };
  const store = new VoiceprintStore(file, storage);
  const embedding = new Float32Array(192);
  embedding[0] = 1;
  store.save(embedding);
  const guest = store.saveGuest({
    name: "来宾昵称",
    embedding,
    durationSec: 5,
  });
  assert.match(guest.id, /^profile-/);
  assert.equal(guest.embedding, undefined);
  assert(!fs.readFileSync(file).includes(Buffer.from("来宾昵称")));
  assert.equal(fs.statSync(file).mode & 0o077, 0);
  for (const id of ["owner", "guest-1", "profile-madeup"])
    assert.throws(
      () => store.saveGuest({ id, name: "冒名", embedding }),
      /not found/,
    );
  assert.throws(
    () => store.saveGuest({ name: "静音", embedding: new Float32Array(192) }),
    /required/,
  );
  store.renameGuest(guest.id, "新昵称");
  store.reset();
  const loaded = new VoiceprintStore(file, storage);
  assert.equal(loaded.status().enrolled, false);
  assert.equal(loaded.guests()[0].name, "新昵称");
  assert.equal(loaded.profiles()[0].embedding.length, 192);
  loaded.removeGuest(guest.id);
  assert.equal(fs.existsSync(file), false);
});
