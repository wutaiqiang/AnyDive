// Internal-only local recording sink. No upload, transcript, arbitrary path,
// executable or shell is accepted from the renderer.
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const MAX_BYTES = 4 * 1024 ** 3;
const MAX_CHUNK = 16 * 1024 ** 2;
const MAX_DURATION_MS = 15 * 60 * 1000;
function bounded(value, max) {
  return Number.isFinite(value) && value >= 0 && value <= max
    ? Math.round(value)
    : 0;
}
// Shared validation for the private manifest and diagnostic metadata. Never
// accept paths, media bytes or transcript-like strings in health events.
function recordingHealth(details = {}) {
  const out = {
    recordingProfile: details.profile === "detail" ? "detail" : "balanced",
    recordingCodec: ["h264", "vp8", "vp9"].includes(details.codec)
      ? details.codec
      : "unknown",
    captureObserved: details.captureObserved === true,
  };
  for (const [key, max] of Object.entries({
    width: 8192,
    height: 8192,
    frameRate: 120,
    videoBitsPerSecond: 100_000_000,
    captureFrames: 120_000,
    captureFps: 240,
    captureGapMs: MAX_DURATION_MS,
    chunkGapMs: MAX_DURATION_MS,
    writeMs: MAX_DURATION_MS,
    pendingBytes: 100_000_000,
    rendererLagMs: MAX_DURATION_MS,
  }))
    out[key] = bounded(details[key], max);
  return out;
}
function extension(mime) {
  if (typeof mime !== "string" || mime.length > 150)
    throw Error("Invalid recording format.");
  if (/^video\/mp4(?:;\s*codecs=[a-zA-Z0-9., _-]+)?$/.test(mime)) return "mp4";
  if (/^video\/webm(?:;\s*codecs=[a-zA-Z0-9., _-]+)?$/.test(mime))
    return "webm";
  throw Error("Unsupported recording format.");
}
class CaseRecording {
  constructor({
    enabled,
    directory,
    revision = "",
    now = Date.now,
    changed = () => {},
  }) {
    Object.assign(this, { enabled, directory, revision, now, changed });
  }
  check() {
    if (!this.enabled)
      throw Error(
        "Case recording is available only in explicitly enabled internal builds.",
      );
  }
  snapshot() {
    const s = this.active;
    return s
      ? {
          id: s.id,
          state: s.state,
          bytes: s.bytes,
          displayId: s.displayId,
          startedAt: s.startedAt,
          mime: s.mime,
        }
      : this.result || { state: "idle" };
  }
  async start({ mime, displayId }) {
    this.check();
    if (this.active) throw Error("A recording is already active.");
    const ext = extension(mime);
    if (!Number.isSafeInteger(displayId) || displayId <= 0)
      throw Error("Invalid recording display.");
    const id = randomUUID();
    const filename = `AnyDive-${new Date(this.now()).toISOString().replace(/[:.]/g, "-")}-${id.slice(0, 8)}.${ext}`;
    const session = {
      id,
      mime,
      displayId,
      startedAt: this.now(),
      bytes: 0,
      writtenBytes: 0,
      sequence: 0,
      pendingBytes: 0,
      state: "preparing",
      chain: Promise.resolve(),
      filename,
      partial: path.join(this.directory, filename + ".partial"),
    };
    this.active = session; // Reserve before asynchronous I/O; double click cannot create two files.
    session.opening = (async () => {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      session.handle = await fs.open(session.partial, "wx", 0o600);
    })();
    try {
      await session.opening;
      if (this.active !== session || session.aborting)
        throw Error("Recording cancelled.");
      session.state = "recording";
      session.timer = setTimeout(
        () => this.changed({ ...this.snapshot(), state: "limit" }),
        MAX_DURATION_MS,
      );
      session.timer.unref?.();
      this.changed(this.snapshot());
      return {
        ...this.snapshot(),
        maxDurationMs: MAX_DURATION_MS,
        maxBytes: MAX_BYTES,
      };
    } catch (error) {
      if (this.active === session) await this.abort(session.id);
      throw error;
    }
  }
  current(id) {
    this.check();
    if (!this.active || id !== this.active.id)
      throw Error("Stale recording session.");
    return this.active;
  }
  append(id, sequence, data) {
    const s = this.current(id);
    if (s.state !== "recording" || sequence !== s.sequence)
      throw Error("Out-of-order recording chunk.");
    if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data))
      throw Error("Invalid recording chunk.");
    const bytes = Buffer.from(
      data instanceof ArrayBuffer ? data : data.buffer,
      data.byteOffset || 0,
      data.byteLength,
    );
    if (
      !bytes.length ||
      bytes.length > MAX_CHUNK ||
      s.bytes + bytes.length > MAX_BYTES
    )
      throw Error("Recording size limit reached.");
    if (this.now() - s.startedAt > MAX_DURATION_MS + 15000)
      throw Error("Recording duration limit reached.");
    if (s.pendingBytes + bytes.length > 32 * 1024 ** 2)
      throw Error("Recording writes fell behind.");
    s.sequence++;
    s.bytes += bytes.length;
    s.pendingBytes += bytes.length;
    // Copy before returning control to an untrusted caller; ordered disk writes
    // and backpressure keep memory bounded independently of recording duration.
    const copy = Buffer.from(bytes);
    const next = s.chain.then(async () => {
      if (s.failure) throw s.failure;
      let offset = 0;
      while (offset < copy.length) {
        const { bytesWritten } = await s.handle.write(
          copy,
          offset,
          copy.length - offset,
        );
        if (!bytesWritten) throw Error("Recording disk write failed.");
        offset += bytesWritten;
        s.writtenBytes += bytesWritten;
      }
    });
    s.chain = next
      .catch((error) => {
        s.failure = error;
      })
      .finally(() => {
        s.pendingBytes -= copy.length;
      });
    return next.then(() => ({ bytes: s.bytes, sequence: s.sequence }));
  }
  finish(id, sequence, details = {}) {
    const s = this.current(id);
    if (s.finishing) return s.finishing;
    if (s.state !== "recording" || sequence !== s.sequence)
      return Promise.reject(Error("Incomplete recording chunks."));
    // The first terminal operation owns the file handle. A crash/quit abort
    // waits for an already-flushing valid file instead of double-closing it.
    s.state = "saving";
    s.finishing = this.finishSession(s, details);
    return s.finishing;
  }
  async finishSession(s, details) {
    clearTimeout(s.timer);
    this.changed(this.snapshot());
    await s.chain;
    if (s.failure || !s.bytes)
      throw s.failure || Error("Recording contains no video.");
    await s.handle.sync();
    await s.handle.close();
    s.handle = null;
    if (this.active !== s) throw Error("Recording cancelled.");
    const output = path.join(this.directory, s.filename);
    await fs.rename(s.partial, output);
    // The manifest is local, content-free, and never sent to diagnostic upload.
    const meta = {
      schema: 3,
      revision: this.revision,
      mime: s.mime,
      displayId: s.displayId,
      preparedAt: new Date(s.startedAt).toISOString(),
      // Permission dialogs happen before encoding. Do not count them as video.
      durationMs: Number.isSafeInteger(details.durationMs)
        ? Math.max(0, Math.min(MAX_DURATION_MS + 10000, details.durationMs))
        : Math.max(0, this.now() - s.startedAt),
      bytes: s.bytes,
      systemAudio: details.systemAudio === true,
      microphone: details.microphone === true,
      assistantAudio: details.assistantAudio === true,
      systemSignal: details.systemSignal === true,
      systemAudioState: ["waiting", "capturing", "missing"].includes(
        details.systemAudioState,
      )
        ? details.systemAudioState
        : "missing",
      width: bounded(details.width, 8192),
      height: bounded(details.height, 8192),
      frameRate: bounded(details.frameRate, 120),
      videoBitsPerSecond: bounded(details.videoBitsPerSecond, 100_000_000),
      audioDropped: bounded(details.audioDropped, 1_000_000),
      ...recordingHealth(details),
    };
    await fs
      .writeFile(output + ".json", JSON.stringify(meta, null, 2), {
        mode: 0o600,
      })
      .catch(() => {});
    this.last = output;
    this.active = null;
    this.result = { state: "saved", file: output };
    this.changed(this.snapshot());
    return { ...this.result, ...meta };
  }
  abort(id) {
    const s = this.current(id);
    if (s.aborting) return s.aborting;
    s.aborting = (async () => {
      if (s.finishing) {
        try {
          return await s.finishing;
        } catch {
          /* Failed finalization still needs partial-file cleanup. */
        }
      }
      return this.abortSession(s);
    })();
    return s.aborting;
  }
  async abortSession(s) {
    clearTimeout(s.timer);
    s.state = "failed";
    await s.opening.catch(() => {});
    await s.chain;
    await s.handle?.close().catch(() => {});
    s.handle = null;
    if (this.active === s) this.active = null;
    // Keep nonempty partials for diagnosis/recovery; never call them exported videos.
    if (!s.writtenBytes) await fs.unlink(s.partial).catch(() => {});
    this.result = {
      state: "failed",
      partial: s.writtenBytes ? s.partial : undefined,
    };
    this.changed(this.result);
    return this.result;
  }
}
module.exports = {
  CaseRecording,
  extension,
  MAX_DURATION_MS,
  MAX_BYTES,
  MAX_CHUNK,
  recordingHealth,
};
