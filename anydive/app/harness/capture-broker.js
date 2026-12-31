const { WorkScheduler } = require("./scheduler");
const { abortable } = require("../visual-lanes");

// Distinguish a retired capture from owner/source cancellation. Only the
// former may request a bounded fresh capture while the owning work is live.
const contextChanged = () =>
  Object.assign(new DOMException("Capture context changed.", "AbortError"), {
    captureContextChanged: true,
  });

// Read-only reuse, never an input authorization cache. Foreground action
// captures are always fresh. Background semantics may borrow an overview
// already being captured, preserving its original time and sequence number.
class CaptureBroker {
  constructor({
    harness,
    clock = () => performance.now(),
    maxAge = 1000,
  } = {}) {
    this.harness = harness;
    this.clock = clock;
    this.maxAge = maxAge;
    this.scheduler = new WorkScheduler({
      capacity: 1,
      perResource: 1,
      foregroundReserve: 0,
      maxQueued: 8,
      clock,
    });
    this.pending = new Map();
    this.cached = null;
    this.sequence = 0;
    this.generation = 0;
    this.controller = new AbortController();
  }
  async frame(
    {
      key,
      signal,
      boundary,
      background = false,
      reusable = true,
      consumer = "semantics",
      valid = () => true,
    },
    capture,
  ) {
    signal = AbortSignal.any(
      [signal, boundary?.signal, this.controller.signal].filter(Boolean),
    );
    signal.throwIfAborted();
    const sourceRevision = this.harness?.work.sources.screen;
    const generation = this.generation;
    const validContext = () => generation === this.generation && valid();
    const fresh = (entry) =>
      entry &&
      entry.key === key &&
      entry.boundary === boundary &&
      entry.sourceRevision === sourceRevision &&
      validContext() &&
      this.clock() - entry.at >= 0 &&
      this.clock() - entry.at <= this.maxAge;
    if (background && reusable && fresh(this.cached))
      return {
        ...this.cached.frame,
        metrics: { ...this.cached.frame.metrics, reused: true },
      };
    if (background && reusable) {
      const owner = [...this.pending.values()].find(
        (row) =>
          !row.background &&
          row.reusable &&
          row.key === key &&
          row.boundary === boundary &&
          row.generation === generation &&
          row.sourceRevision === sourceRevision &&
          !row.signal?.aborted,
      );
      if (owner) {
        const frame = await abortable(owner.promise, signal);
        signal?.throwIfAborted();
        if (!validContext()) throw contextChanged();
        return { ...frame, metrics: { ...frame.metrics, reused: true } };
      }
    }
    const id = ++this.sequence;
    const work = this.harness?.beginWork({
      kind: "observer",
      token: null,
      signal,
      sources: ["screen"],
    });
    const current = work?.signal || signal;
    const entry = {
      key,
      boundary,
      reusable,
      background,
      generation,
      sourceRevision,
      signal: current,
    };
    const request = (async () => {
      let lease;
      try {
        lease = await this.scheduler.acquire({
          priority: background ? "P3" : "P1",
          resource: "screen",
          signal: current,
          ...(background && { key: consumer }),
        });
        if (!validContext()) throw contextChanged();
        const started = this.clock();
        const raw = await abortable(
          Promise.resolve().then(() => {
            lease.signal.throwIfAborted();
            return capture(lease.signal);
          }),
          lease.signal,
        );
        lease.signal.throwIfAborted();
        if (!validContext()) throw contextChanged();
        const frame = { ...raw, meta: { ...raw?.meta, captureSequence: id } };
        const at = frame.meta.frameTime ?? started;
        if (reusable && frame.images?.length === 1)
          this.cached = { key, frame, at, sourceRevision, boundary };
        return frame;
      } finally {
        lease?.release();
        work?.close();
        this.pending.delete(id);
      }
    })();
    entry.promise = request;
    this.pending.set(id, entry);
    return request;
  }
  clear() {
    this.cached = null;
    this.generation++;
    this.controller.abort(contextChanged());
    this.controller = new AbortController();
  }
}

module.exports = { CaptureBroker };
