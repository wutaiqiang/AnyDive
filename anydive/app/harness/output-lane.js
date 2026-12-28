// Nonterminal output is work with an owner and a receipt, not task completion.
// This lane has no input authority. Its bounded journal lives in shared task
// memory; adapters (reading, explanation, etc.) only validate their payload.
class OutputLane {
  constructor({
    memory,
    token,
    signal,
    check = () => {},
    deliver,
    report = () => {},
    receipt = () => {},
  }) {
    Object.assign(this, {
      token: token && Object.freeze({ ...token }),
      signal,
      check,
      deliver,
      report,
      receipt,
    });
    const sameGoal = (a, b) => a?.scope === b?.scope && a?.goalId === b?.goalId;
    if (!memory.outputJournal || !sameGoal(memory.outputJournal.owner, token))
      memory.outputJournal = {
        owner: token ? { ...token } : null,
        serial: 0,
        rows: [],
      };
    this.reservations = 0;
    this.journal = memory.outputJournal;
    this.rows = this.journal.rows;
    // History may survive a resume; promises and playback leases never do.
    for (const row of this.rows)
      if (row.state === "queued") row.state = "interrupted";
  }
  context() {
    return {
      policy:
        "Output receipts only, not whole-task success or current visibility. queued/interrupted text is not verified delivered. A new goal cannot inherit these receipts as its own output.",
      outputs: structuredClone(this.rows.slice(-6)),
    };
  }
  notify(row, settled = true) {
    // A telemetry/history sink cannot change whether playback completed.
    // Adapters own delivery failures; sinks own their own diagnostics.
    if (settled) {
      try {
        this.receipt(structuredClone(row));
      } catch {}
    }
    try {
      this.report({ ...row, text: undefined });
    } catch {}
  }
  throwIfFailed() {
    this.signal.throwIfAborted();
    if (this.failure) throw this.failure;
  }
  async drain() {
    if (this.admission) await this.admission;
    await this.waitDelivery();
  }
  async waitDelivery() {
    this.signal.throwIfAborted();
    if (this.pending) await this.pending;
    this.signal.throwIfAborted();
    this.check();
  }
  submit(value) {
    // One delivering output and one waiting producer, never an unbounded FIFO.
    if (this.reservations >= 2)
      return Promise.reject(Error("Output lane is full; wait for delivery."));
    this.reservations++;
    let started = false;
    const admission = Promise.resolve(this.admission)
      .then(async () => {
        await this.waitDelivery();
        await this.start(value);
        started = true;
      })
      .catch((error) => {
        if (!started) this.reservations--;
        throw error;
      });
    // Invalid payload admission can be repaired; an actual playback failure
    // remains in pending/failure and still blocks every later commit.
    this.admission = admission.catch(() => {});
    return admission;
  }
  async start({ purpose, text, source }) {
    if (
      typeof purpose !== "string" ||
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 1500
    )
      throw Error("Invalid intermediate output.");
    const row = {
      id: ++this.journal.serial,
      ...(this.token && { owner: { ...this.token } }),
      purpose,
      text,
      source: structuredClone(source),
      state: "queued",
    };
    this.rows.push(row);
    while (
      this.rows.length > 8 ||
      this.rows.reduce((n, r) => n + r.text.length, 0) > 6000
    )
      this.rows.shift();
    const deliveryToken = Object.freeze({
      ...this.token,
      signal: this.signal,
      outputId: row.id,
    });
    const abort = Promise.withResolvers();
    const interrupted = () => abort.reject(this.signal.reason);
    this.signal.addEventListener("abort", interrupted, { once: true });
    // Race cancellation even when an adapter ignores AbortSignal or hangs.
    // A late adapter receipt must not mutate the new task's progress.
    this.pending = Promise.race([
      Promise.resolve().then(() => {
        this.signal.throwIfAborted();
        this.check();
        return this.deliver(text, deliveryToken);
      }),
      abort.promise,
    ])
      .then((receipt) => {
        this.signal.throwIfAborted();
        this.check();
        if (receipt?.completed === false)
          throw new DOMException("Output interrupted", "AbortError");
        row.state = "delivered";
        row.channel = receipt?.spoken === true ? "speech" : "text";
        this.notify(row);
      })
      .catch((error) => {
        this.failure = error;
        row.state = "interrupted";
        this.notify(row);
        throw error;
      })
      .finally(() => {
        this.reservations--;
        this.signal.removeEventListener("abort", interrupted);
      });
    this.pending.catch(() => {});
    this.notify(row, false);
  }
}
module.exports = { OutputLane };
