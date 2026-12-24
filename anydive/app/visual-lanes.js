// Independent visual lanes for the desktop screen and the live camera.
// Each lane keeps its own freshness metadata and publishes Harness events, so
// conversational calls, desktop tasks and explicit call-assist turns can
// subscribe to only the sources they need.
const LANES = Object.freeze(["screen", "camera"]);

function laneName(value) {
  if (value === "screen" || value === "camera") return value;
  throw Error("Unknown visual lane.");
}

function stamp(frame, lane) {
  return {
    ...frame,
    meta: {
      ...(frame?.meta || {}),
      lane,
      sources: [lane],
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

function mergeFrames(primary, extra) {
  if (!extra?.images?.length) return primary;
  if (!primary?.images?.length) return extra;
  const first = primary.meta?.lane || primary.meta?.source || "screen";
  const second = extra.meta?.lane || extra.meta?.source || "camera";
  return {
    ...primary,
    images: [...primary.images, ...extra.images],
    meta: {
      ...primary.meta,
      lane: first,
      sources: [...new Set([...(primary.meta?.sources || [first]), second])],
      imageOrder: [laneLabel(first), laneLabel(second)],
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

class VisualLanes {
  constructor({ sources, harness, clock = () => performance.now() } = {}) {
    if (!sources || !sources.screen || !sources.camera)
      throw Error("Screen and camera lanes are required.");
    this.sources = sources;
    this.harness = harness;
    this.clock = clock;
    this.latestFrames = { screen: null, camera: null };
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
  select(lane, ...args) {
    return this.source(lane).select(...args);
  }
  fence(lane, ...args) {
    return this.source(lane).fence(...args);
  }
  stop(lane) {
    if (lane) return this.source(lane).stop();
    for (const name of LANES) this.source(name).stop();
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
    let cancelTimeout;
    let laneSignal = signal;
    let timeoutPromise;
    if (Number(options.timeoutMs) > 0) {
      const timeout = new AbortController();
      timer = setTimeout(
        () => timeout.abort(Error("Visual lane timed out.")),
        Number(options.timeoutMs),
      );
      laneSignal = signal
        ? AbortSignal.any([signal, timeout.signal])
        : timeout.signal;
      timeoutPromise = new Promise((_, reject) => {
        const onAbort = () =>
          reject(timeout.signal.reason || Error("Visual lane timed out."));
        cancelTimeout = () =>
          timeout.signal.removeEventListener("abort", onAbort);
        timeout.signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    try {
      const request = this.source(name).frame(region, laneSignal, analyze);
      const raw = await (timeoutPromise
        ? Promise.race([request, timeoutPromise])
        : request);
      const frame = stamp(raw, name);
      const at = this.clock();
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
      cancelTimeout?.();
      void started;
    }
  }
  async bundle(
    { primary = "screen", include = ["camera"] } = {},
    region,
    signal,
    analyze,
    options = {},
  ) {
    const main = await this.frame(primary, region, signal, analyze, options);
    const extras = [];
    for (const lane of include) {
      if (lane === primary) continue;
      try {
        extras.push(
          await this.frame(lane, null, signal, undefined, {
            timeoutMs: options.extraTimeoutMs ?? 700,
          }),
        );
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    return extras.reduce((frame, extra) => mergeFrames(frame, extra), main);
  }
}

module.exports = { VisualLanes, LANES, mergeFrames, laneName };
