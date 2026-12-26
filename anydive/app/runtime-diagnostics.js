// Optional, synchronous observations only. Diagnostics must never change a
// request, await a logger, retry an action, or keep a cancelled task alive.
let sink;
let active;
let details;
function configure(report, enabled = () => true, payloads = () => false) {
  sink = report;
  active = enabled;
  details = payloads;
}
function enabled() {
  try {
    return typeof sink === "function" && !!active?.();
  } catch {
    return false;
  }
}
function detailsEnabled() {
  try {
    return enabled() && details?.() === true;
  } catch {
    return false;
  }
}
function record(event, fields) {
  if (!enabled()) return;
  try {
    sink(event, {
      ...require("./interaction-trace").current(),
      ...fields,
    })?.catch?.(() => {});
  } catch {}
}
module.exports = { configure, enabled, detailsEnabled, record };
