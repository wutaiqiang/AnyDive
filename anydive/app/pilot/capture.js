const { primarySource } = require("../screen-frame");
const { abortable } = require("../visual-lanes");
const path = require("node:path");
function bridge() {
  if (process.platform !== "darwin") return null;
  try {
    const lib = require("koffi").load(
      path.join(process.resourcesPath, "Screen.dylib"),
    );
    return {
      start: lib.func("void anydive_start(uint32_t)"),
      stop: lib.func("void anydive_stop(void)"),
      time: lib.func("double anydive_time(void)"),
      pair: lib.func(
        "int anydive_pair(uint32_t, double, int, int, int, int, void *, int)",
      ),
      read: lib.func(
        "int anydive_read(uint32_t, double, int, int, int, int, void *, int)",
      ),
    };
  } catch {
    return null;
  }
}
const jpeg = (buffer) => "data:image/jpeg;base64," + buffer.toString("base64");
class Capture {
  constructor({ screen, capturer, api = bridge(), beforeSnapshot }) {
    this.screen = screen;
    this.capturer = capturer;
    this.api = api;
    this.beforeSnapshot = beforeSnapshot;
    this.generation = 0;
    this.fenceController = new AbortController();
    this.boundary = Object.freeze({
      sequence: 0,
      at: performance.now(),
      signal: this.fenceController.signal,
    });
  }
  displays() {
    const p = this.screen.getPrimaryDisplay();
    return [p, ...this.screen.getAllDisplays().filter((d) => d.id !== p.id)];
  }
  select(index = 1) {
    const d = this.displays()[index - 1];
    if (!d) throw Error("Display not available.");
    if (
      this.display?.id !== d.id ||
      this.display?.scaleFactor !== d.scaleFactor ||
      JSON.stringify(this.display?.bounds) !== JSON.stringify(d.bounds)
    ) {
      this.stop();
      this.display = d;
      this.index = index;
      this.api?.start(d.id);
      this.fence();
    } else this.index = index;
  }
  fence() {
    const previous = this.fenceController;
    const at = performance.now();
    this.after = this.api?.time() ?? performance.now();
    this.fenceController = new AbortController();
    this.boundary = Object.freeze({
      sequence: this.boundary.sequence + 1,
      at,
      signal: this.fenceController.signal,
    });
    // Advance the existing post-input barrier through asynchronous readers,
    // not just the next native read. No new wait or model call is introduced.
    previous.abort(new DOMException("Capture fence advanced.", "AbortError"));
  }
  stop() {
    this.generation++;
    this.fenceController.abort(
      new DOMException("Capture display changed.", "AbortError"),
    );
    if (this.display) this.api?.stop();
    this.display = null;
  }
  checkDisplay(display, generation) {
    if (!display || display !== this.display || generation !== this.generation)
      throw new DOMException("Capture display changed.", "AbortError");
  }
  async image(region, signal, detail, analyze) {
    signal = AbortSignal.any([signal, this.boundary.signal]);
    signal.throwIfAborted();
    const d = this.display,
      started = performance.now();
    const generation = this.generation;
    this.checkDisplay(d, generation);
    const pair = !!detail?.w && !!this.api?.pair;
    const { x = 0, y = 0, w = 0, h = 0 } = (pair ? detail : region) || {};
    if (this.api) {
      const data = Buffer.allocUnsafe((w ? 24 : 4) * 1024 * 1024);
      const fence = this.after;
      const count = await abortable(
        new Promise((resolve, reject) =>
          (pair ? this.api.pair : this.api.read).async(
            d.id,
            fence,
            x,
            y,
            w,
            h,
            data,
            data.length,
            (error, n) => (error ? reject(error) : resolve(n)),
          ),
        ),
        signal,
      );
      signal.throwIfAborted();
      this.checkDisplay(d, generation);
      const offset = pair ? 20 : 16;
      const split = pair && count > 0 ? data.readUInt32LE(16) : count;
      const capturedAt = count > 0 ? data.readDoubleLE(0) : NaN;
      const receivedAt = this.api.time();
      if (
        count > 0 &&
        count <= data.length - offset &&
        split > 0 &&
        (!pair || split < count) &&
        Number.isFinite(capturedAt) &&
        Number.isFinite(receivedAt) &&
        capturedAt >= fence &&
        capturedAt <= receivedAt + 5
      ) {
        // Native and JS clocks have different origins. Compare on the native
        // clock, then translate via age; never stamp an old buffer as "now".
        const age = Math.max(0, receivedAt - capturedAt);
        const frameTime = performance.now() - age;
        return {
          url: jpeg(data.subarray(offset, offset + split)),
          ...(pair && {
            cropUrl: jpeg(data.subarray(offset + split, offset + count)),
          }),
          age,
          frameTime,
          encode: data.readDoubleLE(8),
          source: "stream",
        };
      }
    }
    const image = await this.snapshot(!!w || !!detail?.w, signal);
    this.checkDisplay(d, generation);
    return this.encode(image, region, detail, analyze, started, "snapshot");
  }
  async snapshot(high, signal) {
    signal = AbortSignal.any([signal, this.boundary.signal]);
    const d = this.display,
      generation = this.generation;
    this.checkDisplay(d, generation);
    const restore = await this.beforeSnapshot?.(signal);
    try {
      signal.throwIfAborted();
      this.checkDisplay(d, generation);
      const scale = high
        ? d.scaleFactor
        : Math.min(
            d.scaleFactor,
            1440 / Math.max(d.bounds.width, d.bounds.height),
          );
      const sources = await abortable(
        this.capturer.getSources({
          types: ["screen"],
          thumbnailSize: {
            width: Math.round(d.bounds.width * scale),
            height: Math.round(d.bounds.height * scale),
          },
        }),
        signal,
      );
      signal.throwIfAborted();
      this.checkDisplay(d, generation);
      const image = primarySource(sources, d)?.thumbnail;
      if (!image || image.isEmpty())
        throw Error("Could not capture the main display.");
      return image;
    } finally {
      if (typeof restore === "function") restore();
    }
  }
  // Encode the overview and optional detail from one snapshot. Only pass
  // uncompressed overview pixels to the local visual analyzer.
  encode(image, region, detail, analyze, started, source) {
    const t = performance.now();
    const crop = ({ x, y, w, h }) => {
      const size = image.getSize();
      return image.crop({
        x: Math.floor((x * size.width) / 1000),
        y: Math.floor((y * size.height) / 1000),
        width: Math.max(1, Math.floor((w * size.width) / 1000)),
        height: Math.max(1, Math.floor((h * size.height) / 1000)),
      });
    };
    let view = region?.w ? crop(region) : image;
    let cropUrl;
    if (detail?.w) {
      const { width, height } = image.getSize();
      if (Math.max(width, height) > 1440)
        view = image.resize(
          width > height ? { width: 1440 } : { height: 1440 },
        );
      cropUrl = jpeg(crop(detail).toJPEG(93));
    }
    const analysis = analyze?.(view);
    const url = jpeg(
      view.toJPEG(region?.w ? 93 : source === "window" ? 88 : 78),
    );
    return {
      url,
      cropUrl,
      analysis,
      age: performance.now() - started,
      frameTime: started,
      encode: performance.now() - t,
      source,
    };
  }
  async frame(region, signal, analyze) {
    const boundary = this.boundary;
    signal = AbortSignal.any([signal, boundary.signal]);
    const t = performance.now();
    const display = this.display,
      generation = this.generation,
      index = this.index;
    this.checkDisplay(display, generation);
    const full = await this.image(
      null,
      signal,
      this.api && !this.api.pair ? null : region,
      analyze,
    );
    const images = [full.url];
    if (full.cropUrl) images.push(full.cropUrl);
    else if (region?.w) {
      const before = performance.now();
      const crop = await this.image(region, signal);
      images.push(crop.url);
      full.age += performance.now() - before;
      full.encode += crop.encode;
    }
    const point = this.screen.getCursorScreenPoint(),
      b = display.bounds;
    this.checkDisplay(display, generation);
    const time = Math.round(performance.now());
    // Do not report coordinates from a different display or outside a scoped window.
    const dx = point.x - b.x,
      dy = point.y - b.y;
    const cursor =
      dx >= 0 && dy >= 0 && dx < b.width && dy < b.height
        ? [
            Math.round((1000 * dx) / b.width),
            Math.round((1000 * dy) / b.height),
          ]
        : null;
    const displayIds = this.displays().map((_, i) => i + 1);
    return {
      images,
      ...(full.analysis && { analysis: full.analysis }),
      meta: {
        time,
        // Keep the acquisition clock's precision: truncating it can put a
        // genuinely post-fence snapshot just before its fractional boundary.
        frameTime: full.frameTime,
        captureFence: boundary.sequence,
        captureAfter: boundary.at,
        display: index,
        displayId: display.id,
        displayBounds: { ...b },
        scaleFactor: display.scaleFactor,
        displays: displayIds,
        coordinate_system: "normalized_1000",
        cursor,
        crop: region?.w ? [region.x, region.y, region.w, region.h] : undefined,
      },
      metrics: {
        source: full.source,
        age: full.age,
        encode: full.encode,
        capture: performance.now() - t,
      },
    };
  }
}
module.exports = { Capture };
