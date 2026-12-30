// AX may synchronously re-enter AppKit when a system-wide hit lands on our
// overlay. A Worker thread is NOT a native crash boundary: use a separate
// process, so that neither an AppKit assertion nor an FFI fault kills the UI.
const methods = new Set([
  "snapshot",
  "matches",
  "press",
  "activate",
  "focusState",
  "editableFocus",
]);

function macAdapter({
  fork = (...args) => require("electron").utilityProcess.fork(...args),
  clock = () => performance.now(),
  report = (fields) =>
    require("../runtime-diagnostics").record("native-access", fields),
} = {}) {
  let child,
    pending,
    sequence = 0,
    unavailableUntil = 0;
  const budget = (method) =>
    (method === "snapshot" ? 310 : 520) + (child ? 0 : 1000);
  function diagnose(reason, extra = {}) {
    // Only fixed reasons, durations and exit codes. Never native reports,
    // control labels, request bodies, environment or stderr.
    try {
      report({ stage: "action", state: "failed", reason, ...extra });
    } catch {}
  }
  function stop(current) {
    if (child === current) child = null;
    if (pending?.child === current) pending.finish(null);
    try {
      current.kill();
    } catch {}
  }
  function close() {
    if (child) stop(child);
  }
  function invoke(method, { signal, check, ...target } = {}) {
    if (
      signal?.aborted ||
      pending ||
      !methods.has(method) ||
      clock() < unavailableUntil ||
      (!child && !["snapshot", "editableFocus"].includes(method))
    )
      return Promise.resolve(null);
    // Pay bounded process startup only on a cold helper, not on every frame.
    const expiresAt = Date.now() + budget(method);
    if (!child) {
      try {
        child = fork(require.resolve("./helper"), [String(process.pid)], {
          env: {},
          execArgv: [],
          stdio: "ignore",
          serviceName: "AnyDive Accessibility",
          // Koffi uses generated executable trampolines. The packaged Plugin
          // helper carries our existing native-module entitlements.
          allowLoadingUnsignedLibraries: true,
          disclaim: false,
        });
      } catch {
        unavailableUntil = clock() + 1000;
        diagnose("native-helper-start");
        return Promise.resolve(null);
      }
      const created = child;
      const failed = (reason, extra) => {
        if (child !== created) return;
        unavailableUntil = clock() + 1000;
        diagnose(reason, extra);
        stop(created);
      };
      created.on("error", () => failed("native-helper-error"));
      created.once("exit", (code) =>
        failed("native-helper-exit", {
          ...(Number.isInteger(code) && { exitCode: code }),
        }),
      );
    }
    const current = child,
      id = ++sequence,
      started = clock();
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        current.off("message", receive);
        signal?.removeEventListener("abort", abort);
        if (pending?.id === id) pending = null;
        resolve(signal?.aborted ? null : result);
      };
      const receive = (message) => {
        if (message?.id === id && child === current) finish(message.result);
      };
      const abort = () => {
        diagnose("native-helper-cancelled", {
          durationMs: Math.round(clock() - started),
        });
        // Killing a helper can race an already-dispatched action. Return no
        // evidence, NOT "not-dispatched"; callers must inspect before replay.
        stop(current);
      };
      pending = { child: current, id, finish };
      current.on("message", receive);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) return abort();
      try {
        current.postMessage({
          id,
          method,
          target,
          expiresAt,
        });
      } catch {
        unavailableUntil = clock() + 1000;
        diagnose("native-helper-send");
        stop(current);
      }
    });
  }
  return {
    budget,
    close,
    ...Object.fromEntries(
      [...methods].map((method) => [
        method,
        (options) => invoke(method, options),
      ]),
    ),
  };
}
module.exports = { macAdapter };
