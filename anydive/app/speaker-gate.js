// Owner voice gating for live speech.
//
// Buffers the current utterance's microphone audio, embeds it with the local
// CAM++ voiceprint model, and decides whether the speaker is the enrolled
// owner. Non-owner speech must not interrupt a running task or become a
// command. Unenrolled devices have an explicit compatibility policy. Short,
// quiet or failed evaluations remain UNKNOWN, never implicit owner matches.
const { cosine } = require("./voiceprint");

// Calibrated from live macOS logs: the owner's own commands commonly land at
// 0.36-0.41 when the microphone mixes in room or speaker audio, while other
// speakers fall below ~0.25 in those cases. These observations are not a
// biometric accuracy guarantee; identity and echo admission remain separate.
const DEFAULT_THRESHOLD = 0.34;
const MIN_RMS = 0.004;

function toSamples(value) {
  if (value instanceof Float32Array) return value;
  if (value instanceof Int16Array) {
    const out = new Float32Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = value[i] / 32768;
    return out;
  }
  if (value instanceof ArrayBuffer) return toSamples(new Int16Array(value));
  if (ArrayBuffer.isView(value))
    return toSamples(
      new Int16Array(
        value.buffer,
        value.byteOffset,
        Math.floor(value.byteLength / 2),
      ),
    );
  return new Float32Array(0);
}

function level(samples) {
  if (!samples.length) return 0;
  let total = 0;
  for (let i = 0; i < samples.length; i++) total += samples[i] * samples[i];
  return Math.sqrt(total / samples.length);
}

const UNKNOWN = (reason = "idle") => ({
  known: false,
  owner: true,
  score: 0,
  reason,
});

// Return the part of the ring buffer that actually contains sound. The
// window (2.5 s) usually has silence before the utterance begins, and
// averaging embeddings over silence drags a short command's score down.
function voiced(pcm, rate, floor) {
  const frame = Math.max(1, Math.round(rate * 0.02));
  let first = -1,
    last = -1;
  for (let i = 0; i + frame <= pcm.length; i += frame) {
    let sum = 0;
    for (let j = 0; j < frame; j++) {
      const value = pcm[i + j];
      sum += value * value;
    }
    if (Math.sqrt(sum / frame) >= floor) {
      if (first < 0) first = i;
      last = i + frame;
    }
  }
  if (first < 0) return pcm;
  const pad = Math.round(rate * 0.08);
  return pcm.subarray(
    Math.max(0, first - pad),
    Math.min(pcm.length, last + pad),
  );
}

class SpeakerGate {
  constructor({
    model,
    template,
    profiles,
    diarize = false,
    sampleRate = 24000,
    windowSec = 2.5,
    minSec = 0.5,
    threshold = Number(process.env.ANYDIVE_VOICEPRINT_THRESHOLD) ||
      DEFAULT_THRESHOLD,
    shortThreshold = 0.15,
    minRms = MIN_RMS,
    admission = "standard",
    clock = () => performance.now(),
    cooldownMs = 400,
  } = {}) {
    this.model = model;
    this.template = template;
    this.profiles = profiles;
    this.diarize = diarize;
    this.threshold = threshold;
    this.admission = admission === "relaxed" ? "relaxed" : "standard";
    this.shortThreshold = shortThreshold;
    this.minRms = minRms;
    this.clock = clock;
    this.cooldownMs = cooldownMs;
    this.lastStart = 0;
    this.generation = 0;
    this.pending = null;
    this.last = UNKNOWN();
    this.lastCount = 0;
    this.sampleRate = 24000;
    this.windowSec = windowSec;
    this.minSec = minSec;
    this.write = 0;
    this.count = 0;
    this.samplesSeen = 0;
    this.endpoint = null;
    this.setSampleRate(sampleRate);
    this.resize(windowSec);
  }
  resize(windowSec) {
    this.generation++;
    this.pending = null;
    this.maxSamples = Math.max(1, Math.round(windowSec * this.sampleRate));
    this.minSamples = Math.max(1, Math.round(this.minSec * this.sampleRate));
    this.buffer = new Float32Array(this.maxSamples);
    this.write = 0;
    this.count = 0;
    this.samplesSeen = 0;
    this.last = UNKNOWN();
    this.lastCount = 0;
    this.endpoint = null;
  }
  setSampleRate(rate) {
    if (!Number.isFinite(rate) || rate < 8000 || rate > 48000) return;
    if (rate === this.sampleRate) return;
    this.sampleRate = rate;
    if (this.buffer) this.resize(this.windowSec);
  }
  push(value) {
    const samples = toSamples(value);
    if (!samples.length) return;
    this.samplesSeen += samples.length;
    for (let i = 0; i < samples.length; i++) {
      this.buffer[this.write] = samples[i];
      this.write = (this.write + 1) % this.maxSamples;
      if (this.count < this.maxSamples) this.count++;
    }
  }
  clear() {
    this.write = 0;
    this.count = 0;
    this.samplesSeen = 0;
    this.generation++;
    this.pending = null;
    this.last = UNKNOWN();
    this.lastCount = 0;
    this.lastStart = 0;
    this.endpoint = null;
  }
  reset() {
    this.clear();
  }
  discardLiveAudio() {
    if (!this.endpoint) return this.clear();
    // Playback after the endpoint is not evidence for the completed words.
    // Still drop the live ring so the next onset cannot borrow its pre-roll.
    this.write = this.count = this.samplesSeen = 0;
  }
  setAdmission(value) {
    if (!["standard", "relaxed"].includes(value))
      throw Error("Unsupported voice admission mode.");
    if (value === this.admission) return;
    this.admission = value;
    // Never reuse an in-flight/cached verdict under a different policy.
    this.clear();
  }
  // Invalidate old identity without throwing away the current utterance's
  // leading syllable. ASR already keeps up to 300 ms of PCM before onset.
  beginUtterance(preRollMs = 300) {
    const keep = Math.round(
      (this.sampleRate * Math.max(0, Math.min(300, Number(preRollMs) || 0))) /
        1000,
    );
    const pcm = this.current();
    const prefix = keep ? pcm.slice(-keep) : new Float32Array(0);
    this.clear();
    this.push(prefix);
  }
  // A natural pause can reopen the SAME ASR group. Invalidate its endpoint
  // verdict, including an in-flight embedding, without discarding its audio.
  resumeUtterance() {
    this.generation++;
    this.endpoint = null;
    this.last = UNKNOWN();
    this.lastCount = 0;
    this.lastStart = 0;
  }
  endUtterance() {
    this.endpoint = {
      pcm: this.current(),
      rate: this.sampleRate,
      count: this.samplesSeen,
      at: this.clock(),
    };
    this.last = UNKNOWN();
    this.lastCount = 0;
    // Overlap identity with the recognizer's final wait. The pending slot
    // serializes embeddings; never let silence/new PCM replace this evidence.
    void this.verdict().catch(() => {});
  }
  current() {
    if (!this.count) return new Float32Array(0);
    const out = new Float32Array(this.count);
    const start = (this.write - this.count + this.maxSamples) % this.maxSamples;
    if (start + this.count <= this.maxSamples) {
      out.set(this.buffer.subarray(start, start + this.count));
    } else {
      const first = this.maxSamples - start;
      out.set(this.buffer.subarray(start), 0);
      out.set(this.buffer.subarray(0, this.count - first), first);
    }
    return out;
  }
  durationSec() {
    return this.count / this.sampleRate;
  }
  async evaluate(pcm = this.current(), rate = this.sampleRate) {
    const admission = this.admission;
    let template;
    try {
      template =
        typeof this.template === "function"
          ? await this.template()
          : this.template;
    } catch {
      template = null;
    }
    let profiles = [];
    try {
      const list =
        typeof this.profiles === "function"
          ? await this.profiles()
          : this.profiles;
      if (Array.isArray(list))
        profiles = list.filter((row) => row?.embedding && row.embedding.length);
    } catch {
      profiles = [];
    }
    const unregistered = !template?.length && !profiles.length;
    const diarize =
      typeof this.diarize === "function" ? this.diarize() : this.diarize;
    // Multi-person calls still need acoustic clusters without stored profiles.
    // No template means no verified owner: all clusters stay conversation-only.
    // Preserve the explicitly unenrolled single-user desktop compatibility path.
    if (unregistered && !diarize) return UNKNOWN("unenrolled");
    const minSamples = Math.round(this.minSec * rate);
    if (pcm.length < minSamples) return UNKNOWN("short");
    const active = voiced(pcm, rate, this.minRms);
    const input = active.length >= minSamples ? active : pcm;
    // Judge energy on the voiced region, not silence padding around a short
    // command. Do not increase gain or lower the identity threshold.
    if (level(input) < this.minRms) return UNKNOWN("quiet");
    if (typeof this.model?.embedWindowed !== "function")
      return UNKNOWN("unavailable");
    try {
      const embedding = await this.model.embedWindowed(input, rate);
      // A one-second command gives a noisier embedding; require a clearly
      // different voice before rejecting the owner on short audio.
      const seconds = input.length / rate;
      const ordinaryThreshold =
        seconds >= 0.9 && seconds < 1.5
          ? Math.max(this.shortThreshold, this.threshold - 0.15)
          : this.threshold;
      // Opt-in tolerance, not noise-triggered authorization. Do not stack
      // another discount on the existing short-utterance allowance, or relax
      // subsecond clips. These bounds require real-room calibration.
      const threshold =
        admission === "relaxed" && seconds >= 1.5
          ? Math.min(this.threshold, Math.max(0.3, this.threshold - 0.04))
          : ordinaryThreshold;
      const ownerScore = template?.length ? cosine(embedding, template) : -1;
      let guest = null;
      if (profiles.length) {
        for (const profile of profiles) {
          const value = cosine(embedding, profile.embedding);
          // The same noisy clip may weaken a known guest too. Lowering only
          // the owner threshold would erase competing guest evidence.
          if (
            value >= Math.min(ordinaryThreshold, threshold) &&
            (!guest || value > guest.score)
          )
            guest = { profile, score: value };
        }
      }
      // An enrolled guest's stronger match wins even when a short clip also
      // weakly resembles the owner. Loudness never breaks this identity tie.
      const owner =
        !!template?.length &&
        ownerScore >= threshold &&
        (!guest ||
          (admission === "relaxed"
            ? guest.score + 0.05 < ownerScore
            : guest.score <= ownerScore + 0.05));
      if (owner) guest = null;
      const score = template?.length ? ownerScore : (guest?.score ?? -1);
      return {
        known: true,
        owner,
        score: Math.round(score * 1000) / 1000,
        seconds: Math.round(seconds * 10) / 10,
        reason: owner
          ? "matched"
          : guest
            ? "guest"
            : unregistered
              ? "unregistered"
              : "mismatch",
        admission,
        threshold: Math.round(threshold * 1000) / 1000,
        ...(guest && {
          speakerId: String(guest.profile.id || "guest"),
          speakerName: String(guest.profile.name || ""),
          speakerScore: Math.round(guest.score * 1000) / 1000,
        }),
        embedding,
      };
    } catch {
      return UNKNOWN("failed");
    }
  }
  // Warm evaluation while the user is still speaking so final() does not pay
  // the embedding cost. Safe to call on every partial caption.
  start({ force = false } = {}) {
    if (this.endpoint?.verdict) return;
    if (this.pending || (!force && this.count < this.minSamples)) return;
    const now = this.clock();
    if (!force && this.lastStart && now - this.lastStart < this.cooldownMs)
      return;
    this.lastStart = now;
    const generation = this.generation;
    const endpoint = this.endpoint;
    const count = endpoint?.count ?? this.samplesSeen;
    const pending = this.evaluate(
      endpoint?.pcm ?? this.current(),
      endpoint?.rate ?? this.sampleRate,
    )
      .then((verdict) => {
        if (generation === this.generation && endpoint === this.endpoint) {
          this.last = verdict;
          this.lastCount = count;
          if (endpoint) endpoint.verdict = verdict;
        }
        return verdict;
      })
      .finally(() => {
        if (this.pending === pending) this.pending = null;
      });
    this.pending = pending;
  }
  sync() {
    return this.last;
  }
  async verdict() {
    const generation = this.generation;
    const evidence = () => ({
      ...this.endpoint.verdict,
      evidenceSource: "endpoint",
      evidenceAgeMs: Math.max(0, Math.round(this.clock() - this.endpoint.at)),
    });
    if (this.pending) {
      try {
        await this.pending;
      } catch {}
    }
    if (generation !== this.generation) return UNKNOWN("stale");
    if (this.endpoint?.verdict) return evidence();
    if (
      !this.endpoint &&
      this.lastCount &&
      this.last.known &&
      this.samplesSeen - this.lastCount < this.sampleRate * 0.5
    ) {
      return this.last;
    }
    // Final admission must use the completed utterance, not an old onset
    // mismatch (or an old permissive short-clip match). The caller's existing
    // voiceprint budget bounds this wait; expiry stays UNKNOWN, never owner.
    this.start({ force: true });
    if (this.pending) await this.pending;
    if (generation !== this.generation) return UNKNOWN("stale");
    if (this.endpoint?.verdict) return evidence();
    return this.last;
  }
}

module.exports = { SpeakerGate, toSamples, level, DEFAULT_THRESHOLD };
