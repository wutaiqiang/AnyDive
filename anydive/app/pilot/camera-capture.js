// Live camera frames for call mode. The renderer owns getUserMedia and pushes
// JPEG data URLs here; only the newest frame stays in memory so it is never
// written to disk. Internal debug builds may save a bounded thumbnail through
// the diagnostics allowlist so a failed call turn can be replayed.
const { cameraOrientation } = require("../camera-orientation");
const MAX_DATA_URL = 8 * 1024 * 1024;
const FRESH_MS = 5000;
const jpeg = (buffer) => "data:image/jpeg;base64," + buffer.toString("base64");

class CameraCapture {
  constructor({
    nativeImage,
    now = () => performance.now(),
    mirrored = () => false,
  } = {}) {
    this.nativeImage = nativeImage;
    this.now = now;
    this.mirrored = mirrored;
    this.index = 1;
    this.sequence = 0;
    this.generation = 0;
    this.enabled = false;
    this.after = 0;
    this.latest = null;
    this.waiters = new Set();
    this.display = {
      id: "camera",
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      scaleFactor: 1,
    };
  }
  orientation() {
    return cameraOrientation(this.mirrored());
  }
  refreshOrientation() {
    // A preview toggle changes interpretation, not pixels or capture freshness.
    if (this.latest)
      this.latest.meta = {
        ...this.latest.meta,
        cameraOrientation: this.orientation(),
      };
    return this.latest;
  }
  displays() {
    return [this.display];
  }
  setEnabled(enabled) {
    this.enabled = !!enabled;
    if (!this.enabled) this.clear();
  }
  select() {
    return this.display;
  }
  fence() {
    // Use arrival sequence as well as time: two renderer frames can arrive
    // within one clock tick. A fence always asks for a newer observation.
    this.after = this.sequence;
  }
  stop() {
    this.clear();
  }
  clear() {
    this.generation++;
    this.latest = null;
    const waiters = [...this.waiters];
    for (const waiter of waiters)
      waiter.reject(Error("Camera frame unavailable."));
  }
  push(dataUrl, { ageMs = 0 } = {}) {
    if (
      !this.enabled ||
      !Number.isFinite(ageMs) ||
      ageMs < 0 ||
      ageMs > FRESH_MS
    )
      return false;
    const capturedAt = this.now() - ageMs;
    if (typeof dataUrl !== "string" || dataUrl.length > MAX_DATA_URL)
      return false;
    if (
      !/^data:image\/(?:jpeg|jpg|webp|png);base64,[A-Za-z0-9+/=]+$/.test(
        dataUrl,
      )
    )
      return false;
    let image;
    try {
      image = this.nativeImage.createFromDataURL(dataUrl);
    } catch {
      return false;
    }
    if (!image || image.isEmpty()) return false;
    const { width, height } = image.getSize();
    if (!width || !height) return false;
    this.latest = {
      url: dataUrl,
      at: capturedAt,
      sequence: ++this.sequence,
      width,
      height,
      image,
      meta: { source: "camera", cameraOrientation: this.orientation() },
    };
    this.display.bounds = { x: 0, y: 0, width, height };
    const waiters = [...this.waiters];
    for (const waiter of waiters) waiter.resolve(this.latest);
    return true;
  }
  wait(signal, timeoutMs = 2000) {
    if (signal?.aborted)
      return Promise.reject(signal.reason || Error("Aborted"));
    if (
      this.latest &&
      this.latest.sequence > this.after &&
      this.now() - this.latest.at <= FRESH_MS
    )
      return Promise.resolve(this.latest);
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: null,
        reject: null,
        timer: 0,
        onAbort: null,
        done: false,
      };
      const finish = (error, value) => {
        if (waiter.done) return;
        waiter.done = true;
        this.waiters.delete(waiter);
        clearTimeout(waiter.timer);
        if (waiter.onAbort) signal.removeEventListener("abort", waiter.onAbort);
        if (error) reject(error);
        else resolve(value);
      };
      waiter.resolve = (value) => finish(null, value);
      waiter.reject = (error) => finish(error);
      waiter.timer = setTimeout(
        () => waiter.reject(Error("Camera frame unavailable.")),
        timeoutMs,
      );
      if (signal) {
        waiter.onAbort = () => waiter.reject(signal.reason || Error("Aborted"));
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.waiters.add(waiter);
    });
  }
  async snapshot(high, signal) {
    const generation = this.generation;
    const latest = await this.wait(signal);
    signal?.throwIfAborted?.();
    if (!this.enabled || generation !== this.generation)
      throw Error("Camera frame unavailable.");
    return latest.image;
  }
  async image(region, signal, detail, analyze) {
    signal?.throwIfAborted?.();
    if (!this.enabled) {
      return { url: "", age: 0, encode: 0, source: "call" };
    }
    const started = this.now();
    const generation = this.generation;
    const latest = await this.wait(signal);
    signal?.throwIfAborted?.();
    if (!this.enabled || generation !== this.generation)
      throw Error("Camera frame unavailable.");
    const hasRegion = !!(region && region.w);
    const hasDetail = !!(detail && detail.w);
    if (!hasRegion && !hasDetail && typeof analyze !== "function") {
      return {
        url: latest.url,
        age: this.now() - latest.at,
        capturedAt: latest.at,
        encode: 0,
        source: "camera",
        cameraOrientation: this.orientation(),
      };
    }
    const source = latest.image;
    const size = source.getSize();
    const crop = (r) =>
      source.crop({
        x: Math.floor((r.x * size.width) / 1000),
        y: Math.floor((r.y * size.height) / 1000),
        width: Math.max(1, Math.floor((r.w * size.width) / 1000)),
        height: Math.max(1, Math.floor((r.h * size.height) / 1000)),
      });
    const view = hasRegion ? crop(region) : source;
    const analysis = typeof analyze === "function" ? analyze(view) : undefined;
    const url = hasRegion ? jpeg(view.toJPEG(90)) : latest.url;
    const cropUrl = hasDetail ? jpeg(crop(detail).toJPEG(92)) : undefined;
    const elapsed = this.now() - started;
    return {
      url,
      ...(cropUrl && { cropUrl }),
      ...(analysis && { analysis }),
      age: this.now() - latest.at,
      capturedAt: latest.at,
      encode: elapsed,
      source: "camera",
      cameraOrientation: this.orientation(),
    };
  }
  async frame(region, signal) {
    const t = this.now();
    if (!this.enabled) {
      const time = Math.round(this.now());
      return {
        images: [],
        meta: {
          time,
          frameTime: time,
          display: 1,
          displays: [1],
          coordinate_system: "normalized_1000",
          cursor: null,
          source: "call",
          camera: false,
        },
        metrics: { source: "call", age: 0, encode: 0, capture: 0 },
      };
    }
    // Encode overview and detail from the same renderer observation. Two
    // separate waits can otherwise combine a person's old pose with a new one.
    const generation = this.generation;
    const full = await this.image(null, signal, region);
    signal?.throwIfAborted?.();
    if (!this.enabled || generation !== this.generation)
      throw Error("Camera frame unavailable.");
    const images = [];
    if (full.url) images.push(full.url);
    if (region?.w) {
      if (full.cropUrl) images.push(full.cropUrl);
    }
    const time = Math.round(this.now());
    return {
      images,
      ...(full.analysis && { analysis: full.analysis }),
      meta: {
        time,
        frameTime: full.capturedAt,
        display: 1,
        displays: [1],
        coordinate_system: "normalized_1000",
        cursor: null,
        source: "camera",
        camera: true,
        cameraOrientation: full.cameraOrientation,
        ...(region?.w && { crop: [region.x, region.y, region.w, region.h] }),
      },
      metrics: {
        source: "camera",
        age: full.age,
        encode: full.encode,
        capture: this.now() - t,
      },
    };
  }
}
module.exports = { CameraCapture };
