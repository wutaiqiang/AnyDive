const { setTimeout: delay } = require("node:timers/promises");
const { createHash } = require("node:crypto");
// Independent read-only observer; does not spend planner/recovery attempts.
// A timeout/error is still waiting, NEVER evidence of successful login.
async function wait({
  signal,
  capture,
  review,
  check = () => {},
  publish = () => {},
  intervalMs = 1000,
  clock = () => performance.now(),
}) {
  let lastHash,
    lastReview = -Infinity;
  while (true) {
    signal.throwIfAborted();
    check();
    const sample = await capture(signal);
    signal.throwIfAborted();
    check();
    const hash =
      sample?.image && createHash("sha256").update(sample.image).digest("hex");
    if (
      hash &&
      (hash !== lastHash || clock() - lastReview >= 15000) &&
      clock() - lastReview >= 3000
    ) {
      lastHash = hash;
      lastReview = clock();
      let result;
      try {
        result = await review(sample, signal);
      } catch {
        signal.throwIfAborted();
      }
      signal.throwIfAborted();
      check();
      if (result?.outcome === "verified" && result.evidence?.trim()) {
        publish("ready", sample, result);
        return { ...result, frame: sample.frame };
      }
      publish("waiting", sample, result);
    }
    await delay(intervalMs, null, { signal });
  }
}
module.exports = { wait };
