// This entry point runs only in an Electron utility process, never in a
// worker_threads Worker or the UI process. Native handles stay in this process.
function serve(port, adapter, clock = Date.now) {
  const methods = new Set([
    "snapshot",
    "matches",
    "press",
    "activate",
    "focusState",
    "editableFocus",
  ]);
  let busy = false;
  port.on("message", async ({ data } = {}) => {
    const { id, method, target, expiresAt } = data || {};
    if (!Number.isSafeInteger(id) || id <= 0) return;
    let result = null;
    const signal = {
      get aborted() {
        return clock() >= expiresAt;
      },
    };
    if (
      !busy &&
      methods.has(method) &&
      Number.isFinite(expiresAt) &&
      expiresAt > clock() &&
      expiresAt <= clock() + 2000 &&
      target &&
      typeof target === "object" &&
      !Array.isArray(target)
    ) {
      busy = true;
      try {
        result = await adapter[method]({ ...target, signal });
        if (signal.aborted) result = null;
      } catch {
        result = null;
      } finally {
        busy = false;
      }
    }
    port.postMessage({ id, result });
  });
}
module.exports = { serve };
if (require.main === module) {
  const hostPid = Number(process.argv[2]);
  if (!process.parentPort || !Number.isSafeInteger(hostPid) || hostPid <= 0)
    throw Error("Accessibility helper requires its owning process.");
  const adapter = require("./mac").loadAdapter({ hostPid });
  process.once("exit", () => adapter.dispose());
  serve(process.parentPort, adapter);
}
