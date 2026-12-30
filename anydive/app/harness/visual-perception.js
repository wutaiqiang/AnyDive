const { abortable } = require("../visual-lanes");
const { frameHash } = require("./visual-evidence");
const trace = require("../interaction-trace");
const changedContext =
  "Context changed: only the earlier frame-level summary and sceneFacts remain. Query-specific facts are withheld. Re-evaluate the latest request against the current image.";
function transient(error) {
  // Bad credentials/model/schema need configuration changes, not blind
  // probes. Recover only transport/deadline/temporary HTTP failures.
  if (["Arrearage", "insufficient_quota"].includes(error?.code)) return false;
  return (
    error?.name === "TimeoutError" ||
    [408, 429].includes(error?.status) ||
    (error?.status >= 500 && error.status <= 599) ||
    /^(?:ECONN|ENET|EHOST|EAI_|ETIMEDOUT|UND_ERR_)/u.test(
      error?.code || error?.cause?.code || "",
    ) ||
    (error instanceof TypeError &&
      /fetch failed|network error/iu.test(error.message))
  );
}

// Two resident, independent consumers, each with ONE running request and ONE
// latest frame. Capture/ASR never wait for VLM, and the planner never waits for
// this worker. Source, context and frame versions are separate ownership axes.
class VisualPerception {
  constructor({
    harness,
    detect = require("../perception-model").observe,
    context,
    route,
    sourceKey,
    enabled = () => true,
    passive = () => false,
    clock = () => performance.now(),
    wall = Date.now,
    intervalMs = 1000,
    sourceIntervalMs = {},
    maxAgeMs = 5000,
    timeoutMs = 4800,
    retryMs = 10000,
    circuitCooldownMs = 30000,
    maxCircuitProbes = 3,
    report = () => {},
    onInteraction = () => {},
  } = {}) {
    Object.assign(this, {
      harness,
      detect,
      context,
      route,
      sourceKey,
      enabled,
      passive,
      clock,
      wall,
      intervalMs,
      sourceIntervalMs,
      maxAgeMs,
      timeoutMs,
      retryMs,
      circuitCooldownMs,
      maxCircuitProbes,
      report,
      onInteraction,
    });
    this.lanes = new Map(
      ["screen", "camera"].map((source) => [
        source,
        {
          source,
          latest: null,
          pending: null,
          job: null,
          timer: null,
          result: null,
          nextAt: 0,
          failures: 0,
          circuit: null,
          retryAt: Infinity,
          probes: 0,
        },
      ]),
    );
  }
  lane(source) {
    const lane = this.lanes.get(source);
    if (!lane) throw Error("Unknown perception source.");
    return lane;
  }
  interval(source) {
    const value = this.sourceIntervalMs[source];
    return Number.isFinite(value) && value > 0 ? value : this.intervalMs;
  }
  emit(row) {
    // Diagnostics are a sink, never another failure source for capture or VLM.
    try {
      this.report(row);
    } catch {}
  }
  valid(source, frame) {
    return (
      this.enabled(source) &&
      frame.sourceKey === this.sourceKey(source) &&
      this.clock() >= frame.at &&
      this.clock() - frame.at <=
        require("../model-timeouts").visualAgeMs(this.maxAgeMs)
    );
  }
  offer(source, frame) {
    const lane = this.lane(source);
    if (
      !this.enabled(source) ||
      !frame?.url ||
      typeof frame.url !== "string" ||
      frame.url.length > 8 * 1024 * 1024 ||
      !Number.isFinite(frame.at) ||
      !Number.isSafeInteger(frame.sequence) ||
      frame.sequence < 1
    )
      return false;
    const key = this.sourceKey(source);
    if (lane.latest?.sourceKey !== key) this.reset(source);
    if (
      lane.latest &&
      (frame.at < lane.latest.at || frame.sequence < lane.latest.sequence)
    )
      return false;
    const sample = {
      url: frame.url,
      at: frame.at,
      sequence: frame.sequence,
      // Both clock domains are explicit; renderer time is converted at ingress.
      wallTime: this.wall() - Math.max(0, this.clock() - frame.at),
      meta: structuredClone(frame.meta || {}),
      sourceKey: key,
      hash: frameHash(frame.url, frame.meta),
    };
    if (!this.valid(source, sample)) return false;
    lane.latest = sample;
    // A shared camera producer supplies both scene evidence and interaction
    // proposals. Keep its frame/cache here, but never post a duplicate VLM call.
    if (this.passive(source)) return true;
    lane.pending = sample;
    this.drain(lane);
    return true;
  }
  refresh() {
    // A corrected utterance can re-analyze an unchanged image. No capture and
    // no FIFO of obsolete partial transcripts is created here.
    for (const lane of this.lanes.values()) {
      if (this.passive(lane.source)) continue;
      if (lane.latest && this.valid(lane.source, lane.latest)) {
        lane.pending = lane.latest;
        this.drain(lane);
      }
    }
  }
  // An external event deserves fresh evidence even if the pixels did not
  // change. Retire only background screen inference; never cancel ASR/brain.
  interruptForInteraction() {
    const lane = this.lane("screen");
    lane.job?.abort();
    lane.pending = null;
    clearTimeout(lane.timer);
    lane.timer = null;
    lane.nextAt = 0;
  }
  drain(lane) {
    if (this.passive(lane.source)) return;
    if (lane.job || lane.timer || !lane.pending) return;
    if (!this.valid(lane.source, lane.pending)) {
      lane.pending = null;
      return;
    }
    const circuitOpen = lane.circuit === lane.pending.sourceKey;
    if (circuitOpen && !Number.isFinite(lane.retryAt)) return;
    const wait = Math.max(
      0,
      (circuitOpen ? lane.retryAt : lane.nextAt) - this.clock(),
    );
    if (wait) {
      lane.timer = setTimeout(() => {
        lane.timer = null;
        this.drain(lane);
      }, wait);
      lane.timer.unref?.();
      return;
    }
    if (circuitOpen) {
      // One half-open probe at a time, only with a CURRENT opted-in frame.
      lane.circuit = null;
      lane.probes++;
    }
    const frame = lane.pending;
    lane.pending = null;
    let context, route;
    try {
      context = this.context(lane.source);
      route = this.route(lane.source);
    } catch (error) {
      this.failed(lane, frame, error);
      this.emit({ source: lane.source, state: "failed", ...this.health(lane) });
      return;
    }
    // Do not rejuvenate analyzedAt/capturedAt for an unchanged image. It may
    // be sampled again only after the old observation has actually expired.
    if (
      lane.result?.frameHash === frame.hash &&
      lane.result.contextKey === context.key &&
      this.clock() - lane.result.capturedAt <
        require("../model-timeouts").visualAgeMs(this.maxAgeMs) -
          this.interval(lane.source)
    )
      return;
    if (!route) return;
    void this.run(lane, frame, context, route);
  }
  async run(lane, frame, context, route) {
    const controller = new AbortController();
    lane.job = controller;
    lane.nextAt = this.clock() + this.interval(lane.source);
    const started = this.clock();
    const timer = setTimeout(
      () =>
        controller.abort(
          new DOMException("Perception deadline.", "TimeoutError"),
        ),
      require("../model-timeouts").visualMs(0)
        ? require("../model-timeouts").visualMs(0) + 300
        : this.timeoutMs,
    );
    let work;
    const origin = trace.create(lane.source);
    try {
      work = trace.run(origin, () =>
        this.harness?.beginWork({
          kind: "observer",
          token: null,
          sources: [lane.source],
          signal: controller.signal,
        }),
      );
      const signal = work?.signal || controller.signal;
      const value = await abortable(
        Promise.resolve().then(
          trace.bind(() => {
            signal.throwIfAborted();
            return this.detect(route, frame, context, signal);
          }, origin),
        ),
        signal,
      );
      signal.throwIfAborted();
      if (lane.job !== controller || !this.valid(lane.source, frame)) {
        this.emit({
          ...origin,
          source: lane.source,
          state: "skipped",
          reason:
            frame.sourceKey !== this.sourceKey(lane.source)
              ? "target-changed"
              : "stale-frame",
          frame: frame.sequence,
          frameAgeMs: Math.max(0, Math.round(this.clock() - frame.at)),
          durationMs: Math.round(this.clock() - started),
        });
        return;
      }
      this.commit(lane, frame, context, value);
      this.emit({
        ...origin,
        ...lane.result,
        state: "completed",
        durationMs: Math.round(this.clock() - started),
        frameAgeMs: Math.round(this.clock() - frame.at),
      });
    } catch (error) {
      if (lane.job !== controller) return;
      const yielded = work?.signal.aborted && !controller.signal.aborted;
      const cancelled =
        yielded ||
        error?.name === "AbortError" ||
        error?.code === "HARNESS_QUEUE_FULL";
      if (!cancelled) this.failed(lane, frame, error);
      this.emit({
        ...origin,
        source: lane.source,
        state: cancelled ? "cancelled" : "failed",
        durationMs: Math.round(this.clock() - started),
        frameAgeMs: Math.max(0, Math.round(this.clock() - frame.at)),
        ...this.health(lane),
      });
    } finally {
      clearTimeout(timer);
      work?.close();
      if (lane.job === controller) {
        lane.job = null;
        this.drain(lane);
      }
    }
  }
  // Admit evidence from the single external camera worker. The source key and
  // context are captured BEFORE inference, never regenerated on receipt.
  accept(source, frame, context, value, sourceKey) {
    if (
      !this.passive(source) ||
      typeof frame?.url !== "string" ||
      !frame.url ||
      frame.url.length > 8 * 1024 * 1024 ||
      typeof sourceKey !== "string" ||
      !context?.key
    )
      return false;
    if (!Number.isSafeInteger(frame.sequence) || frame.sequence < 1)
      return false;
    const sample = {
      ...frame,
      sourceKey,
      meta: structuredClone(frame.meta || {}),
      hash: frameHash(frame.url, frame.meta),
      wallTime: this.wall() - Math.max(0, this.clock() - frame.at),
    };
    const lane = this.lane(source);
    if (
      !this.valid(source, sample) ||
      lane.result?.capturedAt > sample.at ||
      lane.result?.frame >= sample.sequence
    )
      return false;
    this.commit(lane, sample, context, value);
    this.emit({
      ...lane.result,
      state: "completed",
      producer: "resident-video",
    });
    return true;
  }
  commit(lane, frame, context, value) {
    // Project only the observation schema; a model cannot add commands or
    // overwrite lineage by returning extra JSON properties.
    if (
      !value ||
      typeof value.summary !== "string" ||
      !Array.isArray(value.facts) ||
      value.facts.some((fact) => typeof fact !== "string") ||
      (value.sceneFacts !== undefined &&
        (!Array.isArray(value.sceneFacts) ||
          value.sceneFacts.some((fact) => typeof fact !== "string"))) ||
      typeof value.uncertainty !== "string"
    )
      throw Error("Invalid perception result.");
    // ASR partials, a new Goal and dialogue memory can all change while a
    // VLM request is running. Discarding the ENTIRE response would starve
    // the first useful scene under continuous speech. Keep only the
    // context-independent scene, never the old query's facts/uncertainty.
    const contextMatched = context.key === this.context(lane.source).key;
    lane.failures = 0;
    lane.circuit = null;
    lane.retryAt = Infinity;
    lane.probes = 0;
    lane.result = Object.freeze({
      source: lane.source,
      sourceKey: frame.sourceKey,
      frame: frame.sequence,
      frameHash: frame.hash,
      ...(lane.source === "camera" &&
        frame.meta.cameraOrientation && {
          cameraOrientation: structuredClone(frame.meta.cameraOrientation),
        }),
      contextKey: context.key,
      contextMatched,
      capturedAt: frame.at,
      clockSession: require("../system-clock").clockSession,
      wallTime: frame.wallTime,
      analyzedAt: this.clock(),
      inputIds: context.inputs.map((row) => row.id),
      goals: context.goals.map(({ id, scope, revision }) => ({
        id,
        scope,
        revision,
      })),
      summary: value.summary.slice(0, 500),
      // These describe the captured scene, not the old query's target or
      // completion. Keep their frame/source/age and referenceOnly status;
      // a new question need not lose an already-read headline or label.
      sceneFacts: (value.sceneFacts || [])
        .slice(0, 3)
        .map((v) => v.slice(0, 200)),
      facts: contextMatched
        ? value.facts.slice(0, 4).map((v) => v.slice(0, 200))
        : [],
      uncertainty: contextMatched
        ? value.uncertainty.slice(0, 300)
        : changedContext,
      referenceOnly: true,
    });
    void this.harness
      ?.publish("perception.observed", lane.result, {
        scope: "observation:" + lane.source,
        lane: "P3",
        source: "visual-perception",
      })
      .catch(() => {});
    if (
      lane.source === "screen" &&
      contextMatched &&
      context.interaction &&
      value.guidance
    )
      void Promise.resolve()
        .then(() => this.onInteraction({ value, frame, context }))
        .catch(() => {});
  }
  failed(lane, frame, error) {
    lane.failures++;
    lane.nextAt = this.clock() + this.retryMs;
    if (lane.failures < 3) return;
    lane.circuit = frame.sourceKey;
    lane.retryAt =
      transient(error) && lane.probes < this.maxCircuitProbes
        ? this.clock() +
          Math.min(300000, this.circuitCooldownMs * 2 ** lane.probes)
        : Infinity;
  }
  health(lane) {
    const circuitOpen = lane.circuit === this.sourceKey(lane.source);
    return {
      failures: lane.failures,
      circuitOpen,
      retryAfterMs:
        circuitOpen && Number.isFinite(lane.retryAt)
          ? Math.max(0, Math.round(lane.retryAt - this.clock()))
          : null,
    };
  }
  read(sources) {
    return sources.flatMap((source) => {
      const result = this.lane(source).result;
      if (
        !result ||
        !this.enabled(source) ||
        result.sourceKey !== this.sourceKey(source) ||
        this.clock() < result.capturedAt ||
        this.clock() - result.capturedAt >
          require("../model-timeouts").visualAgeMs(this.maxAgeMs)
      )
        return [];
      const { sourceKey, ...row } = result;
      const contextMatched =
        result.contextMatched && result.contextKey === this.context(source).key;
      // Scene description and query-focused facts have different lifetimes.
      // A new utterance can use the already-seen scene immediately, but never
      // inherits an old target interpretation. A contextual refresh is queued
      // separately and cannot hold up the decision request.
      return [
        structuredClone({
          ...row,
          contextMatched,
          ...(!contextMatched && {
            facts: [],
            uncertainty: changedContext,
          }),
        }),
      ];
    });
  }
  snapshot() {
    return Object.fromEntries(
      [...this.lanes].map(([source, lane]) => [
        source,
        {
          enabled: !!this.enabled(source),
          producer: this.passive(source) ? "resident-video" : "perception",
          busy: !!lane.job,
          queued: !!lane.pending,
          available: this.read([source]).length > 0,
          ...this.health(lane),
        },
      ]),
    );
  }
  reset(source) {
    for (const lane of source ? [this.lane(source)] : this.lanes.values()) {
      clearTimeout(lane.timer);
      lane.job?.abort(
        new DOMException("Perception source reset.", "AbortError"),
      );
      Object.assign(lane, {
        latest: null,
        pending: null,
        job: null,
        timer: null,
        result: null,
        nextAt: 0,
        failures: 0,
        circuit: null,
        retryAt: Infinity,
        probes: 0,
      });
    }
  }
}
module.exports = { VisualPerception };
