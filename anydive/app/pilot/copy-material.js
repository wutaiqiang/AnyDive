const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { abortable } = require("../visual-lanes");
const copyKey = (s) =>
  ["press", "hotkey"].includes(s.action) &&
  /^(?:meta|cmd|primary|ctrl)\+c$/u.test(s.text);
const digest = (s) => createHash("sha256").update(s).digest("hex");
const read = async (ctx) =>
  ctx.readClipboardSnapshot
    ? ctx.readClipboardSnapshot()
    : { text: await ctx.readClipboard(), generation: undefined };
// Invoked ONLY around a dispatched Copy shortcut under the input lease. No
// polling of the user's unrelated clipboard; no clipboard data in receipts.
async function before(step, ctx, signal) {
  if (
    !copyKey(step) ||
    (!ctx.readClipboard && !ctx.readClipboardSnapshot) ||
    !ctx.collectMaterial
  )
    return;
  try {
    signal?.throwIfAborted();
    ctx.checkWork?.();
    const bounded = AbortSignal.any(
      [signal, AbortSignal.timeout(350)].filter(Boolean),
    );
    const value = await abortable(
      Promise.resolve().then(() => read(ctx)),
      bounded,
    );
    signal?.throwIfAborted();
    ctx.checkWork?.();
    if (!value || typeof value.text !== "string") return;
    return { hash: digest(value.text), generation: value.generation };
  } catch {
    signal?.throwIfAborted();
    ctx.checkWork?.();
    return;
  }
}
async function after(
  previous,
  ctx,
  receipt,
  signal,
  {
    timeoutMs = 900,
    intervalMs = 30,
    clock = () => performance.now(),
    wait = delay,
  } = {},
) {
  if (!previous) return;
  const started = clock();
  const budget = Number.isFinite(timeoutMs)
    ? Math.min(1500, Math.max(0, timeoutMs))
    : 900;
  const interval = Number.isFinite(intervalMs) ? Math.max(1, intervalMs) : 30;
  const bounded = AbortSignal.any([
    signal,
    AbortSignal.timeout(Math.max(1, budget)),
  ]);
  for (let attempt = 0; attempt < 51; attempt++) {
    signal.throwIfAborted();
    ctx.checkWork?.();
    let sample;
    try {
      sample = await abortable(
        Promise.resolve().then(() => read(ctx)),
        bounded,
      );
    } catch {
      signal.throwIfAborted();
      ctx.checkWork?.();
      break;
    }
    signal.throwIfAborted();
    ctx.checkWork?.();
    const value = sample?.text;
    const counted =
      Number.isSafeInteger(previous.generation) && previous.generation >= 0;
    const changed = counted
      ? Number.isSafeInteger(sample?.generation) &&
        sample.generation >= 0 &&
        sample.generation !== previous.generation
      : typeof value === "string" && digest(value) !== previous.hash;
    if (
      changed &&
      typeof value === "string" &&
      value.trim() &&
      value.length <= 16000
    ) {
      ctx.checkWork?.();
      let row;
      try {
        row = ctx.collectMaterial(value, receipt.frame);
      } catch (error) {
        signal.throwIfAborted();
        ctx.checkWork?.();
        // Optional storage failure cannot turn a dispatched Copy into replay.
      }
      if (row) {
        const keys = (receipt.materialKeys ??= []);
        if (!keys.includes(row.key)) keys.push(row.key);
      }
      receipt.materialCapture = {
        state: row ? "collected" : "unavailable",
        evidence: counted ? "clipboard-generation" : "text-change",
        durationMs: Math.round(clock() - started),
      };
      return;
    }
    const remaining = budget - (clock() - started);
    if (remaining <= 0) break;
    await wait(Math.min(interval, remaining), null, { signal });
  }
  receipt.materialCapture = {
    state: "unconfirmed",
    durationMs: Math.round(clock() - started),
  };
}
module.exports = { before, after };
