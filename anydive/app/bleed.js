// The microphone also hears whatever this computer plays through its speakers.
// ScreenCaptureKit gives us that same audio directly, so a short passage of
// microphone sound can be compared with what was playing at that moment. When
// the two envelopes line up, the words came from the speakers, not the user.
// User speech adds a different envelope and a fresh onset, which lowers the
// correlation, so a spoken command still gets through.

const STEP = 20;
const SPAN = 5000;

class Envelope {
  constructor({ step = STEP, span = SPAN } = {}) {
    this.step = step;
    this.span = span;
    this.buckets = new Map();
    this.latest = null;
  }
  add(timeMs, value) {
    if (!Number.isFinite(timeMs) || !Number.isFinite(value) || value < 0)
      return;
    this.latest = Math.max(this.latest ?? timeMs, timeMs);
    const bucket = Math.floor(timeMs / this.step);
    const previous = this.buckets.get(bucket) ?? 0;
    this.buckets.set(bucket, Math.max(previous, value));
    const cutoff = bucket - Math.ceil(this.span / this.step);
    for (const key of this.buckets.keys())
      if (key < cutoff) this.buckets.delete(key);
  }
  // `count` values ending at `endMs`, oldest first, missing buckets are 0.
  series(endMs, count) {
    const last = Math.floor(endMs / this.step);
    const out = new Float64Array(count);
    for (let i = 0; i < count; i++)
      out[i] = this.buckets.get(last - count + 1 + i) ?? 0;
    return out;
  }
  clear() {
    this.buckets.clear();
    this.latest = null;
  }
}

function correlation(a, b) {
  const n = a.length;
  let meanA = 0,
    meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;
  let numerator = 0,
    squareA = 0,
    squareB = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - meanA,
      y = b[i] - meanB;
    numerator += x * y;
    squareA += x * x;
    squareB += y * y;
  }
  if (squareA <= 1e-12 || squareB <= 1e-12) return 0;
  return numerator / Math.sqrt(squareA * squareB);
}

class BleedDetector {
  constructor({
    step = STEP,
    frames = 75,
    maxLag = 25,
    threshold = 0.9,
    floor = 0.004,
    active = 6,
  } = {}) {
    this.step = step;
    this.frames = frames;
    this.maxLag = maxLag;
    this.threshold = threshold;
    this.floor = floor;
    this.active = active;
    this.mic = new Envelope({ step });
    this.system = new Envelope({ step });
    this.echoGain = null;
    this.echoAt = -Infinity;
  }
  addMic(timeMs, rms) {
    this.mic.add(timeMs, rms);
  }
  addSystem(timeMs, rms) {
    this.system.add(timeMs, rms);
  }
  clear() {
    this.mic.clear();
    this.system.clear();
    this.echoGain = null;
    this.echoAt = -Infinity;
  }
  // Compares the most recent `frames` microphone buckets with the system
  // envelope, allowing for up to `maxLag` buckets of speaker/capture delay.
  measure(endMs) {
    const mic = this.mic.series(endMs, this.frames);
    const system = this.system.series(endMs, this.frames + this.maxLag);
    let micPeak = 0;
    for (let i = 0; i < mic.length; i++) if (mic[i] > micPeak) micPeak = mic[i];
    let score = 0,
      lag = 0;
    for (let shift = 0; shift <= this.maxLag; shift++) {
      const window = system.subarray(
        this.maxLag - shift,
        this.maxLag - shift + this.frames,
      );
      const value = correlation(mic, window);
      if (value > score) {
        score = value;
        lag = shift * this.step;
      }
    }
    let peak = 0,
      loud = 0;
    for (let i = 0; i < this.frames; i++) {
      const value = system[this.maxLag + i];
      if (value > peak) peak = value;
      if (value >= this.floor) loud++;
    }
    const playing = loud >= this.active && peak >= this.floor;
    const shift = Math.round(lag / this.step);
    const aligned = system.subarray(
      this.maxLag - shift,
      this.maxLag - shift + this.frames,
    );
    const referenceAgeMs =
      this.system.latest === null ? Infinity : endMs - this.system.latest;
    const micAgeMs =
      this.mic.latest === null ? Infinity : endMs - this.mic.latest;
    let residual = 0,
      expected = 0;
    const count = Math.min(this.frames, Math.ceil(200 / this.step));
    const calibrated =
      this.echoGain !== null &&
      endMs - this.echoAt <= 4000 &&
      referenceAgeMs >= -100 &&
      referenceAgeMs <= 500 &&
      micAgeMs >= -100 &&
      micAgeMs <= 200;
    if (calibrated) {
      for (let i = mic.length - count; i < mic.length; i++) {
        const echo = aligned[i] * this.echoGain;
        residual += Math.max(0, mic[i] - echo) ** 2;
        expected += echo ** 2;
      }
    }
    const nearEnd =
      playing &&
      calibrated &&
      Math.sqrt(residual / count) >
        Math.max(this.floor * 1.5, Math.sqrt(expected / count) * 0.45);
    // Learn the acoustic gain only from correlated playback, not from a new
    // local voice. Digital system PCM and microphone levels are NOT directly
    // comparable; their ratio depends on speaker volume, room and distance.
    if (
      playing &&
      score >= this.threshold &&
      !nearEnd &&
      micPeak >= this.floor &&
      referenceAgeMs >= -100 &&
      referenceAgeMs <= 500 &&
      micAgeMs >= -100 &&
      micAgeMs <= 200
    ) {
      let dot = 0,
        square = 0;
      for (let i = 0; i < mic.length; i++) {
        dot += mic[i] * aligned[i];
        square += aligned[i] ** 2;
      }
      if (square > 1e-12) {
        this.echoGain = dot / square;
        this.echoAt = endMs;
      }
    }
    return {
      score,
      lag,
      playing,
      mic: micPeak,
      system: peak,
      bleed: playing && micPeak >= this.floor && score >= this.threshold,
      nearEnd,
      referenceAgeMs,
      micAgeMs,
    };
  }
}

function rms(pcm) {
  if (!pcm || !pcm.length) return 0;
  let total = 0;
  for (let i = 0; i < pcm.length; i++) {
    const value = pcm[i] / 32768;
    total += value * value;
  }
  return Math.sqrt(total / pcm.length);
}

function samples(data) {
  if (data instanceof ArrayBuffer) return new Int16Array(data);
  if (ArrayBuffer.isView(data))
    return new Int16Array(
      data.buffer,
      data.byteOffset,
      Math.floor(data.byteLength / 2),
    );
  return new Int16Array(0);
}

// While another app is playing through the speakers, the microphone hears it
// too. Suppress the owner's VAD only when the mic envelope is explained by
// the captured system audio (pure bleed). When the owner speaks over the
// media, the correlation drops and the gate passes their voice through.
// Never suppress while AnyDive itself is speaking, so barge-in stays instant.
function micGate(probability, state, outputSpeaking = false) {
  if (probability === undefined || outputSpeaking) return probability;
  if (!state?.playing) return probability;
  if (!state.bleed) return probability;
  if (state.nearEnd) return probability;
  // A microphone clearly louder than the captured playback has extra voice
  // mixed in, even if a steady loud passage keeps the envelopes correlated.
  if (state.system > 0 && state.mic > state.system * 1.35) return probability;
  return 0;
}

// Pure speaker playback must not fill the owner voiceprint ring buffer: a
// 2.5 s window of video audio drags the owner's score down even after they
// start speaking over it. While AnyDive itself is talking, keep sampling so
// an interruption can still be recognized.
function voiceprintSample(state, outputSpeaking = false) {
  // Use the same mixed-voice evidence as micGate. Previously VAD admitted
  // the louder owner but enrollment sampling threw that very audio away,
  // leaving ownerVerdict short/quiet and rejecting the final command.
  return (
    !(state?.bleed && !outputSpeaking) ||
    state?.nearEnd === true ||
    (state.system > 0 && state.mic > state.system * 1.35)
  );
}

module.exports = {
  BleedDetector,
  Envelope,
  correlation,
  rms,
  samples,
  micGate,
  voiceprintSample,
};
