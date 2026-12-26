// Native input is not an HTTP lease: abort revokes permission to send, but
// cannot release exclusivity until the holder's native cleanup has finished.
// P0 key/button releases bypass check(); no model work may delay those releases.
const aborted = (reason) => new DOMException(reason, "AbortError");
const busy = () =>
  Object.assign(Error("Desktop input is still being released. Try again."), {
    code: "INPUT_BUSY",
  });
const unsafe = () =>
  Object.assign(
    Error(
      "Could not confirm released keys/buttons. Release them manually and restart AnyDive before continuing.",
    ),
    { code: "INPUT_RELEASE_UNCONFIRMED" },
  );

class InputArbiter {
  constructor({
    maxQueued = 8,
    waitMs = 1500,
    clock = () => performance.now(),
    report = () => {},
  } = {}) {
    if (
      !Number.isInteger(maxQueued) ||
      maxQueued < 1 ||
      !Number.isFinite(waitMs) ||
      waitMs <= 0
    )
      throw Error("Invalid input limits.");
    Object.assign(this, { maxQueued, waitMs, clock, report });
    this.queue = [];
    this.serial = 0;
    this.active = null;
    this.blocked = false;
  }
  event(job, operation) {
    try {
      this.report({
        ...job.origin,
        operation,
        leaseId: job.id,
        inputSource: job.source,
        queueMs: Math.round(
          Math.max(0, (job.started ?? this.clock()) - job.at),
        ),
        durationMs:
          job.started == null
            ? 0
            : Math.round(Math.max(0, this.clock() - job.started)),
      });
    } catch {}
  }
  job({ signal, check = () => {}, source = "pilot" } = {}) {
    signal?.throwIfAborted();
    check();
    signal?.throwIfAborted();
    if (this.blocked) throw unsafe();
    const controller = new AbortController();
    return {
      origin: require("../interaction-trace").current(),
      id: ++this.serial,
      source,
      check,
      at: this.clock(),
      controller,
      signal: AbortSignal.any([signal, controller.signal].filter(Boolean)),
      state: "waiting",
    };
  }
  tryAcquire(options) {
    const job = this.job(options);
    if (this.active || this.queue.length) return null;
    return this.start(job);
  }
  acquire(options) {
    let job;
    try {
      job = this.job(options);
    } catch (error) {
      return Promise.reject(error);
    }
    if (!this.active && !this.queue.length) {
      try {
        return Promise.resolve(this.start(job));
      } catch (error) {
        return Promise.reject(error);
      }
    }
    if (this.queue.length >= this.maxQueued) return Promise.reject(busy());
    return new Promise((resolve, reject) => {
      Object.assign(job, { resolve, reject });
      job.cancel = () => {
        if (job.state !== "waiting") return;
        this.remove(job);
        job.state = "closed";
        this.event(job, "cancelled");
        reject(job.signal.reason);
      };
      job.signal.addEventListener("abort", job.cancel, { once: true });
      job.timer = setTimeout(() => job.controller.abort(busy()), this.waitMs);
      this.queue.push(job);
      this.event(job, "queued");
    });
  }
  remove(job) {
    clearTimeout(job.timer);
    if (job.cancel) job.signal.removeEventListener("abort", job.cancel);
    this.queue = this.queue.filter((other) => other !== job);
  }
  start(job) {
    job.signal.throwIfAborted();
    job.check();
    job.signal.throwIfAborted();
    this.remove(job);
    job.started = this.clock();
    job.state = "active";
    this.active = job;
    job.cancel = () => this.event(job, "cancelled");
    job.signal.addEventListener("abort", job.cancel, { once: true });
    this.event(job, "acquired");
    return Object.freeze({
      signal: job.signal,
      check: () => {
        job.signal.throwIfAborted();
        if (this.active !== job || job.state !== "active")
          throw aborted("Input lease ended.");
        job.check();
        job.signal.throwIfAborted();
      },
      release: ({ clean = true } = {}) => {
        if (job.state !== "active") return;
        job.state = "closed";
        this.remove(job);
        // A failed native release must not let the next owner type with a
        // modifier/button left down. Restart is an explicit recovery boundary.
        if (!clean) this.blocked = true;
        this.active = null;
        this.event(job, clean ? "released" : "blocked");
        if (this.blocked) {
          for (const waiting of [...this.queue])
            waiting.controller.abort(unsafe());
        } else this.drain();
      },
    });
  }
  drain() {
    while (!this.active && this.queue.length && !this.blocked) {
      const job = this.queue[0];
      try {
        job.resolve(this.start(job));
      } catch (error) {
        this.remove(job);
        job.state = "closed";
        job.reject(error);
      }
    }
  }
  cancel(reason = "Input cancelled.") {
    // Capture the old queue first: cleanup can synchronously release the active
    // game lease. That must not admit a queued operation during cancellation.
    const waiting = [...this.queue];
    for (const job of waiting) job.controller.abort(aborted(reason));
    this.active?.controller.abort(aborted(reason));
  }
  snapshot() {
    return {
      active: !!this.active,
      cancelling: !!this.active?.signal.aborted,
      queued: this.queue.length,
      blocked: this.blocked,
    };
  }
}
module.exports = { InputArbiter };
