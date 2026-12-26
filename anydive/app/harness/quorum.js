// Generic multi-route quorum runner used by screenshot grounding, multi-crop
// planning and any other fan-out whose first agreeing votes are enough.
//
// It runs the tasks concurrently, cancels the remaining work as soon as a
// winner exists (or after a short grace window when only non-answers have
// arrived), and bounds the total wait with a deadline.
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

async function runQuorum({
  tasks,
  signal,
  quorum = 0.8,
  graceMs = 600,
  deadlineMs = 5000,
  // When the deadline arrives and no usable answer exists yet, wait this much
  // longer before aborting the remaining routes. A slow route can be the only
  // one whose crop actually contains the target.
  emptyGraceMs = 0,
  isQuorum,
  hasWinner,
} = {}) {
  const list = Array.isArray(tasks) ? tasks : [];
  const total = list.length;
  if (!total) return { results: [], settled: 0, aborted: false };
  const minimum = Math.max(
    1,
    Math.min(total, Math.ceil(total * clamp(Number(quorum) || 0.8, 0.1, 1))),
  );
  if (signal?.aborted)
    return { results: [], settled: 0, aborted: true, minimum };
  const local = new AbortController();
  const combined = signal
    ? AbortSignal.any([signal, local.signal])
    : local.signal;
  const results = new Array(total);
  let settled = 0;
  let closed = false;
  let abortAfter = false;
  let reason = "settled";
  let resolveQuorum;
  const reached = new Promise((resolve) => (resolveQuorum = resolve));
  let graceTimer = null;
  let deadlineTimer = null;
  let lateTimer = null;
  // deadline aborts before settling so cancelled routes are visible to the
  // caller; quorum/grace settles first and aborts survivors after the
  // caller snapshots their partial results.
  const finish = (abort, immediate = false, why = "quorum") => {
    if (closed) return;
    closed = true;
    reason = why;
    if (graceTimer) clearTimeout(graceTimer);
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (lateTimer) clearTimeout(lateTimer);
    if (abort) {
      if (immediate) local.abort();
      else abortAfter = true;
    }
    resolveQuorum();
  };
  // The caller's cancellation ends the race even if a route ignores its signal.
  const onAbort = () => finish(true, false, "cancelled");
  combined.addEventListener("abort", onAbort, { once: true });
  const meta = () => ({ settled, total, minimum });
  const onDeadline = () => {
    if (closed) return;
    if (
      Number(emptyGraceMs) > 0 &&
      hasWinner &&
      settled < minimum &&
      !hasWinner(results, meta())
    ) {
      lateTimer = setTimeout(
        () => finish(true, true, "deadline"),
        Number(emptyGraceMs),
      );
      return;
    }
    finish(true, true, "deadline");
  };
  if (Number(deadlineMs) > 0)
    deadlineTimer = setTimeout(onDeadline, Number(deadlineMs));
  const check = () => {
    if (closed) return;
    const ready = isQuorum ? isQuorum(results, meta()) : settled >= minimum;
    if (!ready) return;
    const winner = hasWinner ? hasWinner(results, meta()) : true;
    if (winner || !(Number(graceMs) > 0)) return finish(true);
    if (!graceTimer)
      graceTimer = setTimeout(
        () => finish(true, false, "no-winner"),
        Number(graceMs),
      );
  };
  const workers = list.map(async (task, index) => {
    try {
      results[index] = await task(combined);
    } catch (error) {
      results[index] = {
        state: combined.aborted ? "cancelled" : "error",
        error,
      };
      if (combined.aborted) return;
    }
    settled++;
    check();
  });
  await Promise.race([
    Promise.allSettled(workers).then(() => finish(false, false, "settled")),
    reached,
  ]);
  combined.removeEventListener("abort", onAbort);
  // A deadline aborted routes before settling; let their rejection handlers
  // record the cancelled state before we snapshot the partial results.
  if (local.signal.aborted && typeof setImmediate === "function")
    await new Promise((resolve) => setImmediate(resolve));
  const snapshot = results.slice();
  if (abortAfter) local.abort();
  return {
    results: snapshot,
    reason,
    settled: snapshot.filter(Boolean).length,
    aborted: abortAfter || local.signal.aborted,
    minimum,
  };
}

module.exports = { runQuorum };
