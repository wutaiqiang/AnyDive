const { parse } = require("./dsl");
const { execute } = require("./execute");
const { barrier } = require("./action-semantics");

const early = new Set([
  "move",
  "scroll",
  "label",
  "box",
  "line",
  "arrow",
  "circle",
  "highlight",
  "clear",
  "sleep",
]);
class CommandStream {
  constructor(pilot, signal, times, frame, revision, taskState) {
    this.revision = revision;
    this.pilot = pilot;
    this.taskState = taskState;
    this.seen = pilot.seen;
    this.earlySteps = [];
    this.abort = new AbortController();
    this.signal = AbortSignal.any([signal, this.abort.signal]);
    this.times = times;
    this.queue = Promise.resolve();
    this.prefix = "";
    this.parsedSteps = 0;
    this.receipt = { frame, batch: frame, completed: 0 };
  }
  get started() {
    return !!this.callId;
  }
  feed(id, input) {
    const { pilot, signal } = this;
    if (
      signal.aborted ||
      this.budgetPending ||
      this.blocked ||
      pilot.env.holdingForCommand?.() ||
      pilot.env.preview() ||
      this.seen.has(id)
    )
      return;
    if (this.started && this.callId !== id)
      throw Error("Unexpected desktop call.");
    const prefix = input.slice(0, input.lastIndexOf("\n") + 1);
    if (!prefix.startsWith(this.prefix)) throw Error("Changed action stream.");
    const fresh = prefix.slice(this.prefix.length);
    for (const line of fresh.split("\n").slice(0, -1)) {
      if (!line.trim()) {
        this.prefix += line + "\n";
        continue;
      }
      let steps;
      try {
        const parsed = parse(this.prefix + line);
        // Streaming is not a separate authority to run past an observation
        // boundary. Otherwise several scrolls can already be sent before
        // planBatch discards their predicted tail at finalization.
        if (barrier(parsed)) {
          this.blocked = true;
          break;
        }
        steps = parsed.slice(this.parsedSteps);
        this.parsedSteps = parsed.length;
      } catch {
        this.blocked = true;
        break;
      }
      if (!steps.length) {
        this.prefix += line + "\n";
        continue;
      }
      if (steps.some((step) => !early.has(step.action) || step.deletion)) {
        this.blocked = true;
        break;
      }
      this.times.commandAt ??= performance.now();
      if (!this.started) {
        this.callId = id;
        if (pilot.active) pilot.active.executed = true;
        if (pilot.taskMemory)
          pilot.activeBatch = { receipt: this.receipt, callId: id };
        this.onEarly?.();
        pilot.log.push(this.receipt);
        pilot.log = pilot.log.slice(-12);
      }
      this.earlySteps.push(...steps);
      this.prefix += line + "\n";
      Object.assign(this.receipt, {
        requested: this.parsedSteps,
        commands: this.prefix.slice(0, 1400),
      });
      this.queue = this.queue.then(async () => {
        if (this.error || signal.aborted || pilot.env.holdingForCommand?.())
          return;
        const { env, c } = pilot;
        const start = performance.now();
        try {
          const inputWatch = env.disarm();
          await (env.execute || execute)(
            steps,
            pilot.controls(
              env.capture.display,
              inputWatch,
              this.revision,
              this.times,
              this.taskState,
            ),
            signal,
            this.receipt,
          );
          if (!signal.aborted) c.arm();
        } catch (e) {
          this.error = e;
          this.abort.abort(e);
        } finally {
          this.times.streamingMs =
            (this.times.streamingMs || 0) + performance.now() - start;
        }
      });
    }
  }
  async finish(call) {
    if (!this.started) return;
    if (call?.call_id !== this.callId || !call.input.startsWith(this.prefix))
      throw Error("Desktop stream did not match the final batch.");
    await this.queue;
    if (this.error) throw this.error;
    this.signal.throwIfAborted();
    this.times.streamed = this.receipt.completed;
  }
  async cancel() {
    this.abort.abort();
    await this.queue;
    if (this.started) {
      this.receipt.interrupted = true;
      this.receipt.remaining = this.receipt.requested - this.receipt.completed;
      // A superseded stream can settle after the next task has started.
      this.seen.add(this.callId);
      if (this.pilot.activeBatch?.receipt === this.receipt)
        this.pilot.activeBatch = undefined;
    }
  }
}
module.exports = { CommandStream };
