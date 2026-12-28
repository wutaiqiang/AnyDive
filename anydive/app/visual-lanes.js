// Independent visual lanes for the desktop screen and the live camera.
// Each lane keeps its own freshness metadata and publishes Harness events, so
// conversational calls, desktop tasks and explicit call-assist turns can
// subscribe to only the sources they need.
const LANES = Object.freeze(["screen", "camera"]);

function laneName(value) {
  if (value === "screen" || value === "camera") return value;
  throw Error("Unknown visual lane.");
}

function stamp(frame, lane, started) {
  return {
    ...frame,
    meta: {
      ...(frame?.meta || {}),
      lane,
      sources: [lane],
      capturedAt: frame?.meta?.frameTime ?? started,
    },
    metrics: {
      ...(frame?.metrics || {}),
      lane,
    },
  };
}

function laneLabel(lane) {
  return lane === "camera"
    ? "live camera frame for people, gestures and scene context"
    : "desktop screen for coordinates and desktop actions";
}

function mergeFrames(primary, extra, { maxSkewMs = 1500 } = {}) {
  if (!extra?.images?.length) return primary;
  if (!primary?.images?.length) return extra;
  const sourceOf = (frame) =>
    frame.meta?.lane ||
    (frame.meta?.source === "camera" || frame.meta?.camera
      ? "camera"
      : "screen");
  const first = sourceOf(primary);
  const second = sourceOf(extra);
  const capturedAt = (frame) => frame.meta?.capturedAt ?? frame.meta?.frameTime;
  const a = capturedAt(primary),
    b = capturedAt(extra);
  const skew =
    Number.isFinite(a) && Number.isFinite(b) ? Math.abs(a - b) : undefined;
  // These are asynchronous observations, not synchronized video. Never fuse
  // a stale camera pose with a much newer desktop state.
  if (skew > maxSkewMs) return primary;
  const labels = (frame, lane) =>
    frame.meta?.imageOrder?.length === frame.images.length
      ? frame.meta.imageOrder
      : frame.images.map(
          (_, index) => laneLabel(lane) + (index ? " (detail only)" : ""),
        );
  return {
    ...primary,
    images: [...primary.images, ...extra.images],
    meta: {
      ...primary.meta,
      lane: first,
      sources: [...new Set([...(primary.meta?.sources || [first]), second])],
      imageSources: [
        ...(primary.meta?.imageSources || primary.images.map(() => first)),
        ...(extra.meta?.imageSources || extra.images.map(() => second)),
      ],
      imageOrder: [...labels(primary, first), ...labels(extra, second)],
      ...(skew === undefined ? {} : { pairSkewMs: skew }),
      lanes: {
        ...(primary.meta?.lanes || {}),
        [first]: primary.meta,
        [second]: extra.meta,
      },
    },
    metrics: {
      ...primary.metrics,
      primary: primary.metrics,
      [second]: extra.metrics,
    },
  };
}

// Race cancellation even for a capture adapter that does not cooperate. Its
// eventual completion must not re-enter a new turn or update the latest lane.
async function abortable(request, signal) {
  if (signal?.aborted) {
    void Promise.resolve(request).catch(() => {});
    throw signal.reason;
  }
  if (!signal) return request;
  let onAbort;
  const cancelled = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const value = await Promise.race([request, cancelled]);
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// Start both sources together. The optional lane has its own bounded wait;
// a missing camera never delays the desktop by another serial capture window.
async function captureTogether(
  primary,
  secondary,
  signal,
  { timeoutMs = 650, merge = mergeFrames } = {},
) {
  signal?.throwIfAborted();
  if (!secondary) return primary(signal);
  const optional = new AbortController();
  const extraSignal = signal
    ? AbortSignal.any([signal, optional.signal])
    : optional.signal;
  const timer = setTimeout(
    () => optional.abort(Error("Secondary frame timed out.")),
    timeoutMs,
  );
  const primaryRequest = abortable(
    Promise.resolve().then(() => {
      signal?.throwIfAborted();
      return primary(signal);
    }),
    signal,
  );
  const extra = abortable(
    Promise.resolve().then(() => {
      extraSignal.throwIfAborted();
      return secondary(extraSignal);
    }),
    extraSignal,
  ).catch(() => null);
  try {
    const main = await primaryRequest;
    const other = await extra;
    signal?.throwIfAborted();
    return merge(main, other);
  } finally {
    clearTimeout(timer);
    optional.abort();
  }
}

class VisualLanes {
  constructor({ sources, harness, clock = () => performance.now() } = {}) {
    if (!sources || !sources.screen || !sources.camera)
      throw Error("Screen and camera lanes are required.");
    this.sources = sources;
    this.harness = harness;
    this.clock = clock;
    this.latestFrames = { screen: null, camera: null };
    this.inflight = { screen: new Set(), camera: new Set() };
    this.sequence = { screen: 0, camera: 0 };
  }
  source(lane) {
    const name = laneName(lane);
    const source = this.sources[name];
    return typeof source === "function" ? source() : source;
  }
  display(lane) {
    return this.source(lane).display;
  }
  index(lane) {
    return this.source(lane).index;
  }
  boundary(lane) {
    return this.source(lane).boundary;
  }
  select(lane, ...args) {
    return this.source(lane).select(...args);
  }
  fence(lane, ...args) {
    return this.source(lane).fence(...args);
  }
  stop(lane) {
    for (const name of lane ? [laneName(lane)] : LANES) {
      for (const controller of this.inflight[name]) controller.abort();
      this.latestFrames[name] = null;
      this.source(name).stop();
    }
  }
  image(lane, ...args) {
    return this.source(lane).image(...args);
  }
  snapshot(lane, ...args) {
    return this.source(lane).snapshot(...args);
  }
  latest(lane) {
    return this.latestFrames[laneName(lane)] || null;
  }
  snapshotState() {
    return { ...this.latestFrames };
  }
  publish(lane, frame, extra = {}) {
    const event = {
      lane,
      at: extra.at,
      imageCount: frame.images?.length || 0,
      meta: frame.meta,
      metrics: frame.metrics,
      ...(extra.timeoutMs && { timeoutMs: extra.timeoutMs }),
    };
    void this.harness
      ?.publish?.("vision." + lane + ".frame", event, {
        lane: "P3",
        source: "visual-" + lane,
      })
      ?.catch?.(() => {});
  }
  async frame(lane, region, signal, analyze, options = {}) {
    const name = laneName(lane);
    const started = this.clock();
    signal?.throwIfAborted?.();
    let timer;
    const controller = new AbortController();
    this.inflight[name].add(controller);
    const sequence = ++this.sequence[name];
    const laneSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    if (Number(options.timeoutMs) > 0) {
      timer = setTimeout(
        () => controller.abort(Error("Visual lane timed out.")),
        Number(options.timeoutMs),
      );
    }
    try {
      const raw = await abortable(
        Promise.resolve().then(() => {
          laneSignal.throwIfAborted();
          return (options.source || this.source(name)).frame(
            region,
            laneSignal,
            analyze,
          );
        }),
        laneSignal,
      );
      const frame = stamp(raw, name, started);
      const at = this.clock();
      if (sequence !== this.sequence[name]) return frame;
      this.latestFrames[name] = {
        at,
        meta: frame.meta,
        metrics: frame.metrics,
        imageCount: frame.images?.length || 0,
      };
      this.publish(name, frame, {
        at,
        timeoutMs: options.timeoutMs,
      });
      return frame;
    } finally {
      if (timer) clearTimeout(timer);
      this.inflight[name].delete(controller);
    }
  }
  async bundle(
    { primary = "screen", include = ["camera"] } = {},
    region,
    signal,
    analyze,
    options = {},
  ) {
    const extra = [...new Set(include)].filter((lane) => lane !== primary);
    extra.forEach(laneName);
    return captureTogether(
      (current) => this.frame(primary, region, current, analyze, options),
      extra.length
        ? async (current) =>
            Promise.all(
              extra.map((lane) =>
                this.frame(lane, null, current, undefined, {
                  timeoutMs: options.extraTimeoutMs ?? 700,
                }).catch(() => null),
              ),
            )
        : null,
      signal,
      {
        timeoutMs: options.extraTimeoutMs ?? 700,
        merge: (main, frames) =>
          (frames || []).reduce(
            (frame, other) => mergeFrames(frame, other),
            main,
          ),
      },
    );
  }
}

// Stable application adapter: always forward acquisition identity as well as
// images. Never snapshot the boundary at construction or manufacture a clock
// value here: the executor and its next frame must refer to the SAME source.
function createCaptureBridge(lanes, primary, { frame } = {}) {
  return {
    get display() {
      return lanes.display(primary());
    },
    get index() {
      return lanes.index(primary());
    },
    get boundary() {
      return lanes.boundary(primary());
    },
    select: (...args) => lanes.select(primary(), ...args),
    fence: (...args) => lanes.fence(primary(), ...args),
    stop: (...args) => lanes.stop(primary(), ...args),
    image: (...args) => lanes.image(primary(), ...args),
    snapshot: (...args) => lanes.snapshot(primary(), ...args),
    frame: (...args) =>
      frame ? frame(primary(), ...args) : lanes.frame(primary(), ...args),
  };
}

module.exports = {
  VisualLanes,
  createCaptureBridge,
  LANES,
  mergeFrames,
  laneName,
  captureTogether,
  abortable,
};
