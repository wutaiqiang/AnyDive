// Compensations are typed local adapters, not model-authored undo commands.
// Unknown, destructive and unverifiable effects never acquire a compensator.
const { setTimeout: delay } = require("node:timers/promises");
const { abortable } = require("../visual-lanes");
function same(a, b) {
  return !!a && !!b && a.pid === b.pid && a.bundle === b.bundle;
}
class EffectRecovery {
  constructor({
    ledger,
    input,
    adapters,
    allowed = () => true,
    context = () => null,
    clock = () => performance.now(),
    report = () => {},
  }) {
    Object.assign(this, {
      ledger,
      input,
      adapters,
      allowed,
      context,
      clock,
      report,
    });
    this.attempts = new Map();
  }
  list() {
    return this.ledger
      .recoverable()
      .map((row) => ({
        ...row,
        state: this.attempts.get(row.id)?.state || "available",
      }))
      .slice(-12)
      .reverse();
  }
  cancel() {
    this.active?.abort(new DOMException("Recovery superseded", "AbortError"));
  }
  async recover(id, { confirm, signal } = {}) {
    if (this.active) throw Error("A recovery is already in progress.");
    const descriptor = this.ledger.recovery(id),
      adapter = descriptor && this.adapters[descriptor.kind];
    if (!adapter || !this.allowed())
      throw Error("This effect cannot be safely recovered.");
    const old = this.attempts.get(id);
    if (old && ["dispatched", "unknown", "compensated"].includes(old.state))
      throw Error(
        "Recovery may already have happened. Inspect the app; do not repeat it.",
      );
    if (this.attempts.size >= 256 && !this.attempts.has(id))
      throw Error("Recovery journal is full.");
    const controller = (this.active = new AbortController());
    const combined = AbortSignal.any(
      [controller.signal, signal].filter(Boolean),
    );
    const admittedContext = this.context();
    const check = () => {
      combined.throwIfAborted();
      if (
        !this.allowed() ||
        this.context() !== admittedContext ||
        !this.ledger.recovery(id)
      )
        throw Error("Recovery permission or effect changed.");
    };
    const attempt = { effectId: id, state: "prepared", at: this.clock() };
    this.attempts.set(id, attempt);
    const publish = (state) => {
      attempt.state = state;
      this.report({
        ...attempt,
        durationMs: Math.max(0, this.clock() - attempt.at),
      });
    };
    let lease,
      dispatched = false,
      unsettledDispatch = false;
    const wait = (fn) =>
      abortable(
        Promise.resolve().then(() => {
          check();
          lease?.check();
          return fn();
        }),
        lease?.signal || combined,
      );
    try {
      check();
      if (
        typeof confirm !== "function" ||
        (await wait(() => confirm({ id, descriptor }, combined))) !== true
      )
        throw new DOMException("Recovery not confirmed", "AbortError");
      check();
      lease = await this.input.acquire({
        signal: combined,
        check,
        source: "recovery",
      });
      const current = () => {
        lease.check();
        check();
      };
      // Adapter validates a fresh native precondition; neither click nor model
      // confirmation substitutes for proving that this specific effect remains.
      current();
      await wait(() => adapter.prepare(descriptor, combined));
      current();
      const applying = Promise.resolve()
        .then(() => {
          current();
          dispatched = true;
          unsettledDispatch = true;
          publish("dispatched");
          return adapter.apply(descriptor, combined);
        })
        .finally(() => {
          unsettledDispatch = false;
        });
      await abortable(applying, lease.signal);
      current();
      if ((await wait(() => adapter.verify(descriptor, combined))) !== true)
        throw Error(
          "Recovery result is unknown. Inspect the foreground application.",
        );
      current();
      if (
        !this.ledger.compensated(id, {
          type: "observation",
          effectId: id,
          at: this.ledger.clock(),
          detail:
            "The exact predecessor application was freshly observed after restoring focus.",
        })
      )
        throw Error("Recovery receipt changed.");
      publish("compensated");
      return { state: "compensated", effectId: id };
    } catch (error) {
      publish(dispatched ? "unknown" : "failed");
      throw error;
    } finally {
      // A cancelled noncooperative apply may still inject later. It cannot
      // hand an apparently clean native-input lease to the next task.
      lease?.release({ clean: !unsettledDispatch });
      if (this.active === controller) this.active = null;
    }
  }
}
function foregroundAdapter({
  driver,
  observe,
  ownPid,
  previous = () => null,
  clock = () => performance.now(),
}) {
  const live = (identity) =>
    driver.bundlePath?.(identity.pid) === identity.bundle;
  const validate = ({ before, after }) => {
    if (!live(before) || !live(after))
      throw Error("An application exited or changed. Recovery cancelled.");
    const current = observe();
    // A local confirmation dialog may own focus; the remembered native PID
    // must still match this exact effect, not merely the requested app name.
    if (
      !same(current, after) &&
      !(driver.active() === ownPid && previous() === after.pid)
    )
      throw Error("Foreground changed since that effect. Recovery cancelled.");
  };
  return {
    prepare: validate,
    apply(descriptor) {
      // Re-read at the final dispatch boundary, including any time spent
      // acquiring the shared native input lease or confirming the operation.
      validate(descriptor);
      driver.focus(descriptor.before.pid);
    },
    async verify({ before }, signal) {
      const deadline = clock() + 1200;
      do {
        signal.throwIfAborted();
        if (!live(before)) return false;
        if (same(observe(), before)) return true;
        await delay(20, null, { signal });
      } while (clock() < deadline);
      return false;
    },
  };
}
module.exports = { EffectRecovery, foregroundAdapter };
