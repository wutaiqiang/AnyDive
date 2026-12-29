// Bounded admission for asynchronous work. This controls LOCAL request leases,
// not provider billing/compute. Callers must pass the lease signal all the way
// to their reader and reject late results before publishing effects.
const PRIORITY = Object.freeze({ P0: 0, P1: 1, P2: 2, P3: 3 });
const cancelled = (reason) => new DOMException(reason, "AbortError");

class WorkScheduler {
  constructor({
    // Existing high-resolution grounding can fan out to nine crops. Leave
    // room for the planner and observation without serializing that fan-out.
    capacity = 12,
    perResource = 12,
    foregroundReserve = 2,
    maxQueued = 32,
    clock = () => performance.now(),
  } = {}) {
    if (
      ![capacity, perResource, maxQueued].every(
        (n) => Number.isInteger(n) && n > 0,
      ) ||
      !Number.isInteger(foregroundReserve) ||
      foregroundReserve < 0
    )
      throw Error("Invalid scheduler limits.");
    Object.assign(this, {
      capacity,
      perResource,
      foregroundReserve,
      maxQueued,
      clock,
    });
    this.active = new Set();
    this.queue = [];
    this.sequence = 0;
    this.draining = false;
  }
  acquire({
    priority = "P1",
    resource = "default",
    key = null,
    signal,
    preemptible = PRIORITY[priority] >= PRIORITY.P2,
  } = {}) {
    if (!Object.hasOwn(PRIORITY, priority))
      return Promise.reject(Error("Unknown work priority."));
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const job = {
        sequence: ++this.sequence,
        priority: PRIORITY[priority],
        resource,
        key,
        preemptible,
        controller,
        signal: signal
          ? AbortSignal.any([signal, controller.signal])
          : controller.signal,
        queuedAt: this.clock(),
        state: "queued",
        resolve,
        reject,
      };
      job.abort = () => this.finish(job, job.signal.reason);
      job.signal.addEventListener("abort", job.abort, { once: true });
      // Replace only the waiting observation, never continuously restart the
      // active request every time a camera frame arrives.
      if (key !== null)
        for (const previous of [...this.queue])
          if (previous.resource === resource && previous.key === key)
            previous.controller.abort(cancelled("Superseded queued work."));
      if (this.queue.length >= this.maxQueued) {
        const lower = this.queue
          .filter((other) => other.priority > job.priority)
          .sort(
            (a, b) => b.priority - a.priority || a.sequence - b.sequence,
          )[0];
        if (lower)
          lower.controller.abort(cancelled("Evicted by foreground work."));
        else {
          this.finish(
            job,
            Object.assign(Error("The model request queue is full."), {
              code: "HARNESS_QUEUE_FULL",
            }),
          );
          return;
        }
      }
      this.queue.push(job);
      this.drain();
    });
  }
  finish(job, error) {
    if (job.state === "finished") return;
    const queued = job.state === "queued";
    job.state = "finished";
    job.signal.removeEventListener("abort", job.abort);
    this.active.delete(job);
    this.queue = this.queue.filter((other) => other !== job);
    if (queued) job.reject(error ?? cancelled("Work cancelled."));
    this.drain();
  }
  fits(job) {
    const related = [...this.active].filter(
      (other) => other.resource === job.resource,
    );
    if (this.active.size >= this.capacity || related.length >= this.perResource)
      return false;
    if (job.priority < PRIORITY.P2) return true;
    const background = (jobs) =>
      [...jobs].filter((other) => other.priority >= PRIORITY.P2).length;
    return (
      background(this.active) <
        Math.max(1, this.capacity - this.foregroundReserve) &&
      background(related) <
        Math.max(1, this.perResource - this.foregroundReserve)
    );
  }
  drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length) {
        this.queue.sort(
          (a, b) => a.priority - b.priority || a.sequence - b.sequence,
        );
        let job = this.queue.find((candidate) => this.fits(candidate));
        if (!job) {
          // Foreground work may reclaim a lower-priority cancellable lease.
          // Never preempt another foreground request or an unrelated resource
          // when the bottleneck is specifically this endpoint.
          const front = this.queue.find((item) => item.priority < PRIORITY.P2);
          if (!front) break;
          const resourceFull =
            [...this.active].filter((j) => j.resource === front.resource)
              .length >= this.perResource;
          const victim = [...this.active]
            .filter(
              (j) =>
                j.preemptible &&
                j.priority > front.priority &&
                (!resourceFull || j.resource === front.resource),
            )
            .sort((a, b) => b.priority - a.priority)[0];
          if (!victim) break;
          victim.controller.abort(cancelled("Preempted by foreground work."));
          continue;
        }
        this.queue = this.queue.filter((other) => other !== job);
        job.state = "active";
        this.active.add(job);
        job.resolve({
          signal: job.signal,
          queueMs: Math.max(0, this.clock() - job.queuedAt),
          release: () => this.finish(job),
        });
      }
    } finally {
      this.draining = false;
    }
  }
  snapshot() {
    return {
      active: this.active.size,
      queued: this.queue.length,
      capacity: this.capacity,
      background: [...this.active].filter((j) => j.priority >= PRIORITY.P2)
        .length,
    };
  }
}

// One process-wide HTTP window. Model IDs/profiles do not imply independent
// provider capacity, so the caller groups work by endpoint, not by model.
const modelScheduler = new WorkScheduler();
function modelPriority(profile) {
  if (profile === "deliberate") return "P2";
  return ["summary", "prefill"].includes(profile) ? "P3" : "P1";
}

module.exports = { WorkScheduler, modelScheduler, modelPriority };
