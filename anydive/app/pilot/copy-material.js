const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const copyKey = (s) =>
  ["press", "hotkey"].includes(s.action) &&
  /^(?:meta|cmd|primary|ctrl)\+c$/u.test(s.text);
const digest = (s) => createHash("sha256").update(s).digest("hex");
// Invoked ONLY around a dispatched Copy shortcut under the input lease. No
// polling of the user's unrelated clipboard; no clipboard data in receipts.
function before(step, ctx) {
  if (!copyKey(step) || !ctx.readClipboard || !ctx.collectMaterial) return;
  try {
    return digest(String(ctx.readClipboard()));
  } catch {
    return;
  }
}
async function after(previous, ctx, receipt, signal) {
  if (!previous) return;
  for (let i = 0; i < 5; i++) {
    await delay(30, null, { signal });
    signal.throwIfAborted();
    ctx.checkWork?.();
    let value;
    try {
      value = ctx.readClipboard();
    } catch {
      return;
    }
    if (typeof value !== "string" || !value.trim() || value.length > 16000)
      continue;
    if (digest(value) === previous) continue; // unchanged is not a new copy receipt
    const row = ctx.collectMaterial(value, receipt.frame);
    if (row) (receipt.materialKeys ??= []).push(row.key);
    return;
  }
}
module.exports = { before, after };
