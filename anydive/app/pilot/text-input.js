const { Reobserve } = require("../input-guard");
const { abortable } = require("../visual-lanes");

// Literal control characters must never become key presses. In particular,
// newline-in-text is NOT Enter (whose binding belongs to the current app).
const needsClipboard = (step, { literalTyping = false } = {}) =>
  step.action === "paste" ||
  (literalTyping && step.action === "type") ||
  /[\r\n\t\u2028\u2029]/u.test(step.text || "");
const multiline = (step) =>
  ["type", "paste"].includes(step.action) &&
  /[\r\n\u2028\u2029]/u.test(step.text || "");

async function paste(text, { clipboard, driver, signal, check, dispatch }) {
  if (!text) return;
  if (!clipboard?.writeText || !clipboard?.snapshot)
    throw new Reobserve(
      "Literal clipboard input is unavailable. No text was sent; do not substitute Enter or chunked keyboard input.",
      "clipboard-unavailable",
    );
  signal.throwIfAborted();
  await check();
  signal.throwIfAborted();
  // Electron clipboard operations are asynchronous. Never compare a Promise
  // to the draft, or post Paste before the write/readback has completed. Race
  // non-cooperative clipboard IO against both cancellation and a local bound.
  const ioSignal = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
  const io = (fn) =>
    abortable(
      Promise.resolve().then(() => {
        ioSignal.throwIfAborted();
        return fn();
      }),
      ioSignal,
    );
  let written;
  try {
    await io(() => clipboard.writeText(text));
    written = await io(() => clipboard.snapshot());
  } catch {
    signal.throwIfAborted();
    throw new Reobserve(
      "Could not prepare clipboard text. No paste was sent.",
      "clipboard-unavailable",
    );
  }
  if (!written || written.text !== text)
    throw new Reobserve(
      "Clipboard text did not match the complete draft. No paste was sent.",
      "clipboard-changed",
    );
  // Recheck focus/ownership after the async boundary, then read the generation
  // again. A user's intervening copy must neither be overwritten nor pasted.
  await check();
  signal.throwIfAborted();
  let current;
  try {
    current = await io(() => clipboard.snapshot());
  } catch {
    signal.throwIfAborted();
    throw new Reobserve(
      "Clipboard readback failed. No paste was sent.",
      "clipboard-unavailable",
    );
  }
  if (
    !current ||
    current.text !== text ||
    current.generation !== written.generation
  )
    throw new Reobserve(
      "Clipboard changed before paste. Inspect the current draft before continuing.",
      "clipboard-changed",
    );
  // The readback itself awaited IPC. Recheck current focus once more, then
  // use the native synchronous generation to close that final await gap.
  await check();
  signal.throwIfAborted();
  if (
    written.generation !== undefined &&
    clipboard.generation &&
    clipboard.generation() !== written.generation
  )
    throw new Reobserve(
      "Clipboard changed during the final focus check. No paste was sent.",
      "clipboard-changed",
    );
  dispatch();
  await driver.press("primary+v");
  // Do NOT restore on a timer: the receiving app may read the clipboard after
  // key dispatch. Keep the complete text available; never replay on an unknown
  // result. Fresh draft evidence, not clipboard equality, verifies insertion.
}

module.exports = { needsClipboard, multiline, paste };
