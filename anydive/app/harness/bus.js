// Harness bus for AnyDive's sensor → decision → action pipelines.
//
// Components publish typed events instead of calling each other directly.
// Every utterance creates a new intent with a monotonically increasing
// revision; delayed async results carry that revision and are discarded when
// a newer intent supersedes them. Lanes express scheduling priority so
// interrupts and fast paths never wait behind background work.
const LANES = Object.freeze({
  P0: 0, // interrupt, cancel, stop
  P1: 1, // local fast paths and pre-selected commits
  P2: 2, // planning and grounding
  P3: 3, // background: memory, warm-up, captions, prefill
});
const LANE_PRIORITY = LANES;

function normalizeLane(value) {
  return Object.hasOwn(LANES, value) ? value : "P2";
}

class HarnessBus {
  constructor({
    clock = () => performance.now(),
    history = 200,
    maxIntents = 32,
  } = {}) {
    this.clock = clock;
    this.historySize = history;
    this.maxIntents = maxIntents;
    this.listeners = new Map();
    this.intents = new Map();
    this.current = null;
    this.sequence = 0;
    this.log = [];
  }
  intent(text, { source = "user", lane = "P0" } = {}) {
    const previous = this.current;
    if (previous) previous.controller.abort("superseded");
    const id = ++this.sequence;
    const record = {
      id,
      revision: previous ? previous.revision + 1 : 1,
      text: String(text ?? ""),
      source,
      lane: normalizeLane(lane),
      parent: previous?.id ?? null,
      createdAt: this.clock(),
      controller: new AbortController(),
    };
    this.intents.set(id, record);
    if (this.intents.size > this.maxIntents)
      this.intents.delete(this.intents.keys().next().value);
    this.current = record;
    return record;
  }
  revision() {
    return this.current?.revision ?? 0;
  }
  id() {
    return this.current?.id ?? 0;
  }
  text() {
    return this.current?.text ?? "";
  }
  signal() {
    return this.current?.controller.signal ?? null;
  }
  isCurrent(revision) {
    return !!this.current && this.current.revision === revision;
  }
  cancel(reason = "cancelled") {
    const previous = this.current;
    if (!previous) return;
    this.current = null;
    previous.controller.abort(reason);
  }
  on(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
    return () => this.listeners.get(type)?.delete(handler);
  }
  handlers(type) {
    const result = [];
    for (const [pattern, set] of this.listeners) {
      if (
        pattern === type ||
        pattern === "*" ||
        (pattern.endsWith(".*") && type.startsWith(pattern.slice(0, -1)))
      )
        result.push(...set);
    }
    return result;
  }
  event(type, payload = {}, options = {}) {
    const intent =
      options.intent ??
      (options.intentId != null ? this.intents.get(options.intentId) : null) ??
      this.current;
    return {
      type,
      lane: normalizeLane(options.lane ?? "P2"),
      source: options.source ?? "system",
      ts: options.ts ?? this.clock(),
      intentId: intent?.id ?? null,
      revision: options.revision ?? intent?.revision ?? 0,
      payload,
    };
  }
  async publish(type, payload = {}, options = {}) {
    const event = this.event(type, payload, options);
    this.log.push(event);
    if (this.log.length > this.historySize) this.log.shift();
    const targets = this.handlers(type);
    if (!targets.length) return event;
    await Promise.allSettled(
      targets.map((handler) => {
        try {
          return handler(event);
        } catch (error) {
          return Promise.reject(error);
        }
      }),
    );
    return event;
  }
  // True when a delayed result still belongs to the live intent revision.
  stale(revision) {
    return !this.isCurrent(revision);
  }
  // Bounded deadline combined with the caller's signal.
  budget(ms, { signal } = {}) {
    const controller = new AbortController();
    const timer =
      Number(ms) > 0
        ? setTimeout(
            () => controller.abort("budget"),
            Math.min(Number(ms), 2 ** 31 - 1),
          )
        : null;
    const combined = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    return {
      signal: combined,
      deadline: Number(ms) > 0 ? this.clock() + Number(ms) : Infinity,
      close() {
        if (timer) clearTimeout(timer);
        controller.abort("done");
      },
    };
  }
  snapshot() {
    return {
      id: this.id(),
      revision: this.revision(),
      intents: this.intents.size,
      events: this.log.length,
    };
  }
  reset() {
    this.cancel("reset");
    this.intents.clear();
    this.log = [];
  }
}

module.exports = { HarnessBus, LANES, LANE_PRIORITY, normalizeLane };
