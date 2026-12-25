// Local owner voiceprint enrollment and matching.
//
// Features follow Kaldi's fbank configuration used by 3D-Speaker CAM++ and
// sherpa-onnx (16 kHz, 25 ms frames, 10 ms shift, 80 mel bins, povey window,
// snip_edges=false, global-mean normalization). The ONNX model runs locally
// through onnxruntime-web wasm; audio never leaves this computer.
const fs = require("node:fs");
const path = require("node:path");

const SAMPLE_RATE = 16000;
const FRAME_LENGTH = 400; // 25 ms
const FRAME_SHIFT = 160; // 10 ms
const FFT_SIZE = 512;
const NUM_MEL_BINS = 80;
const LOW_FREQ = 20;
const HIGH_FREQ = 7600;
const PREEMPH_COEFF = 0.97;
const FLT_EPSILON = Math.fround(1.1920928955078125e-7);
const EMBEDDING_DIM = 192;
const MODEL_NAME = "campplus_zh_en_fp16.onnx";
const TEMPLATE_VERSION = 1;
const PROFILE_VERSION = 2;
const MAX_GUEST_PROFILES = 16;

function melScale(freq) {
  return 1127 * Math.log(1 + freq / 700);
}

const WINDOW = new Float32Array(FRAME_LENGTH);
for (let i = 0; i < FRAME_LENGTH; i++) {
  const a = (2 * Math.PI * i) / (FRAME_LENGTH - 1);
  WINDOW[i] = Math.pow(0.5 - 0.5 * Math.cos(a), 0.85);
}

function buildMelBanks() {
  const melLow = melScale(LOW_FREQ);
  const melHigh = melScale(HIGH_FREQ);
  const delta = (melHigh - melLow) / (NUM_MEL_BINS + 1);
  const fftBinWidth = SAMPLE_RATE / FFT_SIZE;
  const banks = [];
  for (let bin = 0; bin < NUM_MEL_BINS; bin++) {
    const left = melLow + bin * delta;
    const center = melLow + (bin + 1) * delta;
    const right = melLow + (bin + 2) * delta;
    const entries = [];
    for (let i = 0; i < FFT_SIZE / 2; i++) {
      const mel = melScale(fftBinWidth * i);
      if (mel > left && mel < right) {
        const weight =
          mel <= center
            ? (mel - left) / (center - left)
            : (right - mel) / (right - center);
        entries.push(i, weight);
      }
    }
    banks.push(entries);
  }
  return banks;
}
const MEL_BANKS = buildMelBanks();

const FFT = (() => {
  const bits = Math.log2(FFT_SIZE);
  const reversed = new Uint16Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    let value = 0;
    for (let bit = 0; bit < bits; bit++)
      value |= ((i >> bit) & 1) << (bits - 1 - bit);
    reversed[i] = value;
  }
  const cos = new Float64Array(FFT_SIZE / 2);
  const sin = new Float64Array(FFT_SIZE / 2);
  for (let i = 0; i < FFT_SIZE / 2; i++) {
    cos[i] = Math.cos((-2 * Math.PI * i) / FFT_SIZE);
    sin[i] = Math.sin((-2 * Math.PI * i) / FFT_SIZE);
  }
  return (real, imag) => {
    for (let i = 0; i < FFT_SIZE; i++) {
      const j = reversed[i];
      if (j > i) {
        let t = real[i];
        real[i] = real[j];
        real[j] = t;
        t = imag[i];
        imag[i] = imag[j];
        imag[j] = t;
      }
    }
    for (let size = 2; size <= FFT_SIZE; size <<= 1) {
      const half = size >> 1;
      const step = FFT_SIZE / size;
      for (let start = 0; start < FFT_SIZE; start += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = start + j;
          const b = a + half;
          const tr = real[b] * cos[k] - imag[b] * sin[k];
          const ti = real[b] * sin[k] + imag[b] * cos[k];
          real[b] = real[a] - tr;
          imag[b] = imag[a] - ti;
          real[a] += tr;
          imag[a] += ti;
        }
      }
    }
  };
})();

function isTypedArray(value, Type) {
  return value instanceof Type;
}

// Accepts normalized Float32Array samples in [-1, 1], Int16Array PCM, or
// ArrayBuffer of either. Returns a Float32Array in [-1, 1].
function toFloat32(samples) {
  if (isTypedArray(samples, Int16Array)) {
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) out[i] = samples[i] / 32768;
    return out;
  }
  if (isTypedArray(samples, Float32Array)) return samples;
  if (samples instanceof ArrayBuffer) return new Float32Array(samples.slice(0));
  throw Error("Expected audio samples.");
}

// Linear resampling is only a fallback: the renderer records at 16 kHz.
function resample(samples, fromRate, toRate = SAMPLE_RATE) {
  if (fromRate === toRate) return samples;
  if (!Number.isFinite(fromRate) || fromRate < 4000 || fromRate > 192000)
    throw Error("Unsupported sample rate.");
  const ratio = fromRate / toRate;
  const length = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const position = i * ratio;
    const index = Math.floor(position);
    const fraction = position - index;
    const a = samples[Math.min(index, samples.length - 1)];
    const b = samples[Math.min(index + 1, samples.length - 1)];
    out[i] = a + (b - a) * fraction;
  }
  return out;
}

function numFrames(sampleCount) {
  return Math.floor((sampleCount + FRAME_SHIFT / 2) / FRAME_SHIFT);
}

// Computes log-mel features with global-mean normalization and returns a
// flat Float32Array of shape [frames, NUM_MEL_BINS].
function fbank(samples) {
  const audio = toFloat32(samples);
  const frames = numFrames(audio.length);
  if (frames <= 0) throw Error("Audio too short.");
  const count = audio.length;
  const real = new Float64Array(FFT_SIZE);
  const imag = new Float64Array(FFT_SIZE);
  const power = new Float64Array(FFT_SIZE / 2);
  const frame = new Float64Array(FRAME_LENGTH);
  const features = new Float32Array(frames * NUM_MEL_BINS);
  for (let f = 0; f < frames; f++) {
    const start = f * FRAME_SHIFT + (FRAME_SHIFT >> 1) - (FRAME_LENGTH >> 1);
    for (let s = 0; s < FRAME_LENGTH; s++) {
      let index = start + s;
      while (index < 0 || index >= count) {
        if (index < 0) index = -index - 1;
        else index = 2 * count - 1 - index;
      }
      frame[s] = audio[index];
    }
    let sum = 0;
    for (let s = 0; s < FRAME_LENGTH; s++) sum += frame[s];
    const mean = sum / FRAME_LENGTH;
    for (let s = 0; s < FRAME_LENGTH; s++) frame[s] -= mean;
    for (let s = FRAME_LENGTH - 1; s > 0; s--)
      frame[s] -= PREEMPH_COEFF * frame[s - 1];
    frame[0] -= PREEMPH_COEFF * frame[0];
    real.fill(0);
    imag.fill(0);
    for (let s = 0; s < FRAME_LENGTH; s++) real[s] = frame[s] * WINDOW[s];
    FFT(real, imag);
    for (let i = 0; i < FFT_SIZE / 2; i++)
      power[i] = real[i] * real[i] + imag[i] * imag[i];
    const row = f * NUM_MEL_BINS;
    for (let bin = 0; bin < NUM_MEL_BINS; bin++) {
      const entries = MEL_BANKS[bin];
      let energy = 0;
      for (let k = 0; k < entries.length; k += 2)
        energy += entries[k + 1] * power[entries[k]];
      features[row + bin] = Math.log(Math.max(energy, FLT_EPSILON));
    }
  }
  // Subtract the per-dimension mean across frames (Eigen colwise().mean()).
  for (let bin = 0; bin < NUM_MEL_BINS; bin++) {
    let total = 0;
    for (let f = 0; f < frames; f++) total += features[f * NUM_MEL_BINS + bin];
    const mean = total / frames;
    for (let f = 0; f < frames; f++) features[f * NUM_MEL_BINS + bin] -= mean;
  }
  return { data: features, frames, dim: NUM_MEL_BINS };
}

function l2normalize(values) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i] * values[i];
  const norm = Math.sqrt(sum);
  if (!(norm > 0)) return new Float32Array(values.length);
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = values[i] / norm;
  return out;
}

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0,
    na = 0,
    nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na * nb);
  return denom > 0 ? dot / denom : 0;
}

class VoiceprintModel {
  constructor(options = {}) {
    this.modelPath =
      options.modelPath ||
      process.env.ANYDIVE_VOICEPRINT_MODEL ||
      path.join(__dirname, "..", "assets", MODEL_NAME);
    this.loading = null;
  }
  async load() {
    if (!this.loading) {
      this.loading = (async () => {
        const ort = require("onnxruntime-web/wasm");
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.wasmBinary ??= fs.readFileSync(
          path.join(
            path.dirname(require.resolve("onnxruntime-web/wasm")),
            "ort-wasm-simd-threaded.wasm",
          ),
        );
        this.ort = ort;
        this.session = await ort.InferenceSession.create(
          fs.readFileSync(this.modelPath),
        );
        return this;
      })();
      this.loading.catch(() => {
        this.loading = null;
      });
    }
    return this.loading;
  }
  async embedPcm16(pcm) {
    await this.load();
    const { data, frames } = fbank(pcm);
    const input = new this.ort.Tensor("float32", data, [
      1,
      frames,
      NUM_MEL_BINS,
    ]);
    const output = await this.session.run({ x: input });
    const embedding = output.embedding?.data;
    if (!embedding || embedding.length !== EMBEDDING_DIM)
      throw Error("Unexpected voiceprint embedding.");
    return l2normalize(embedding);
  }
  prepare(samples, sampleRate = SAMPLE_RATE) {
    return resample(toFloat32(samples), sampleRate, SAMPLE_RATE);
  }
  async embed(samples, sampleRate = SAMPLE_RATE) {
    return this.embedPcm16(this.prepare(samples, sampleRate));
  }
  // Splits longer recordings into windows, embeds each, then averages the
  // normalized embeddings. Short recordings embed as a single window.
  async embedWindowed(
    samples,
    sampleRate = SAMPLE_RATE,
    { windowSec = 2, hopSec = 1 } = {},
  ) {
    const pcm = this.prepare(samples, sampleRate);
    const windowSamples = Math.round(windowSec * SAMPLE_RATE);
    const hopSamples = Math.round(hopSec * SAMPLE_RATE);
    if (pcm.length <= windowSamples) return this.embedPcm16(pcm);
    const parts = [];
    let covered = 0;
    let start = 0;
    for (; start + windowSamples <= pcm.length; start += hopSamples) {
      parts.push(
        await this.embedPcm16(pcm.subarray(start, start + windowSamples)),
      );
      covered = start + windowSamples;
    }
    if (pcm.length - covered >= SAMPLE_RATE * 0.8)
      parts.push(await this.embedPcm16(pcm.subarray(covered)));
    if (!parts.length) return this.embedPcm16(pcm);
    const average = new Float32Array(EMBEDDING_DIM);
    for (const part of parts)
      for (let i = 0; i < EMBEDDING_DIM; i++) average[i] += part[i];
    return l2normalize(average);
  }
  close() {
    this.loading = null;
    const session = this.session;
    this.session = null;
    return session?.release?.();
  }
}

class VoiceprintStore {
  constructor(file, storage) {
    this.file = file;
    this.storage = storage;
  }
  _readState() {
    if (!this.file || !fs.existsSync(this.file)) return null;
    try {
      const encrypted = fs.readFileSync(this.file);
      const data = JSON.parse(this.storage.decryptString(encrypted));
      if (!data) return null;
      const valid = (embedding) =>
        Array.isArray(embedding) &&
        embedding.length === EMBEDDING_DIM &&
        embedding.every((value) => Number.isFinite(value));
      if (data.version === TEMPLATE_VERSION) {
        if (!valid(data.embedding)) return null;
        return {
          version: PROFILE_VERSION,
          model: data.model || "campplus-zh-en",
          owner: {
            name: "",
            createdAt: data.createdAt,
            durationSec: data.durationSec,
            embedding: data.embedding,
          },
          guests: [],
        };
      }
      if (data.version !== PROFILE_VERSION) return null;
      const owner =
        data.owner && valid(data.owner.embedding) ? data.owner : null;
      const guests = Array.isArray(data.guests)
        ? data.guests
            .filter(
              (guest) =>
                guest &&
                typeof guest.id === "string" &&
                /^profile-[A-Za-z0-9-]{1,48}$/.test(guest.id) &&
                valid(guest.embedding),
            )
            .slice(-MAX_GUEST_PROFILES)
        : [];
      return {
        version: PROFILE_VERSION,
        model: data.model || "campplus-zh-en",
        owner,
        guests,
      };
    } catch {
      return null;
    }
  }
  _writeState(state) {
    if (!this.storage?.isEncryptionAvailable?.())
      throw Error("Local storage is unavailable.");
    const encrypted = this.storage.encryptString(
      JSON.stringify({
        version: PROFILE_VERSION,
        model: "campplus-zh-en",
        dim: EMBEDDING_DIM,
        owner: state.owner || null,
        guests: (state.guests || []).slice(-MAX_GUEST_PROFILES),
      }),
    );
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + ".tmp-" + process.pid;
    try {
      fs.writeFileSync(temporary, encrypted, { mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
  read() {
    return this._readState()?.owner || null;
  }
  profiles() {
    return (this._readState()?.guests || []).map(({ id, name, embedding }) => ({
      id,
      name,
      role: "guest",
      embedding,
    }));
  }
  guests() {
    return (this._readState()?.guests || []).map(
      ({ id, name, createdAt, durationSec }) => ({
        id,
        name,
        createdAt,
        durationSec,
      }),
    );
  }
  status() {
    const template = this.read();
    return template
      ? {
          enrolled: true,
          createdAt: template.createdAt,
          durationSec: template.durationSec,
          ...(template.name && { name: template.name }),
        }
      : { enrolled: false };
  }
  save(embedding, { durationSec, name } = {}) {
    const state = this._readState() || { owner: null, guests: [] };
    const previous = state.owner;
    state.owner = {
      ...(previous || {}),
      ...(typeof name === "string" && name.trim()
        ? { name: name.trim().slice(0, 40) }
        : {}),
      createdAt: previous?.createdAt || new Date().toISOString(),
      durationSec: Math.round((durationSec || 0) * 10) / 10,
      embedding: Array.from(embedding, (v) => Math.round(v * 1e6) / 1e6),
    };
    this._writeState(state);
    return this.status();
  }
  setOwnerName(name) {
    const value = String(name || "")
      .trim()
      .slice(0, 40);
    if (!value) return false;
    const state = this._readState();
    if (!state?.owner) return true;
    state.owner.name = value;
    this._writeState(state);
    return true;
  }
  saveGuest({ id, name, embedding, durationSec } = {}) {
    const value = String(name || "")
      .trim()
      .slice(0, 40);
    if (
      !value ||
      [...String(name).trim()].length > 40 ||
      /[\p{Cc}]/u.test(value)
    )
      throw Error("Enter a nickname of 1–40 characters.");
    if (
      !embedding ||
      embedding.length !== EMBEDDING_DIM ||
      !Array.from(embedding).every(Number.isFinite) ||
      !Array.from(embedding).some((v) => v !== 0)
    )
      throw Error("Guest voiceprint is required.");
    const state = this._readState() || { owner: null, guests: [] };
    let guestId =
      typeof id === "string" && id.trim() ? id.trim().slice(0, 64) : "";
    let existing = guestId
      ? state.guests.find((guest) => guest.id === guestId)
      : null;
    if (guestId && !existing) throw Error("Guest profile not found.");
    if (!existing && state.guests.length >= MAX_GUEST_PROFILES)
      throw Error("Guest profile limit reached. Remove a profile first.");
    if (!guestId) guestId = "profile-" + require("node:crypto").randomUUID();
    const now = new Date().toISOString();
    const row = {
      ...(existing || {}),
      id: guestId,
      name: value,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      durationSec: Math.round((durationSec || 0) * 10) / 10,
      embedding: Array.from(embedding, (v) => Math.round(v * 1e6) / 1e6),
    };
    state.guests = existing
      ? state.guests.map((guest) => (guest.id === guestId ? row : guest))
      : [...state.guests, row];
    state.guests = state.guests.slice(-MAX_GUEST_PROFILES);
    this._writeState(state);
    return {
      id: row.id,
      name: row.name,
      createdAt: row.createdAt,
      durationSec: row.durationSec,
    };
  }
  removeGuest(id) {
    const state = this._readState();
    if (!state) return [];
    state.guests = state.guests.filter((guest) => guest.id !== id);
    if (!state.owner && !state.guests.length) {
      try {
        fs.unlinkSync(this.file);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    } else this._writeState(state);
    return this.guests();
  }
  renameGuest(id, name) {
    const value = String(name || "")
      .trim()
      .slice(0, 40);
    if (!value) return this.guests();
    const state = this._readState();
    if (!state) return [];
    let changed = false;
    state.guests = state.guests.map((guest) => {
      if (guest.id !== id) return guest;
      changed = true;
      return { ...guest, name: value, updatedAt: new Date().toISOString() };
    });
    if (changed) this._writeState(state);
    return this.guests();
  }
  reset() {
    const state = this._readState();
    if (state?.guests?.length) {
      this._writeState({ ...state, owner: null });
      return this.status();
    }
    try {
      fs.unlinkSync(this.file);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    return this.status();
  }
}

module.exports = {
  SAMPLE_RATE,
  EMBEDDING_DIM,
  MAX_GUEST_PROFILES,
  fbank,
  l2normalize,
  cosine,
  resample,
  toFloat32,
  VoiceprintModel,
  VoiceprintStore,
};
