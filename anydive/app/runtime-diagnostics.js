// Optional, synchronous observations only. Diagnostics must never change a
// request, await a logger, retry an action, or keep a cancelled task alive.
let sink;
let active;
function configure(report, enabled = () => true) {
  sink = report;
  active = enabled;
}
function enabled() {
  try {
    return typeof sink === "function" && !!active?.();
  } catch {
    return false;
  }
}
function record(event, fields) {
  if (!enabled()) return;
  try {
    sink(event, fields)?.catch?.(() => {});
  } catch {}
}
module.exports = { configure, enabled, record };
