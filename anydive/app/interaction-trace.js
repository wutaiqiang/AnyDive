// Correlation only, never authority. No transcript, credentials, names or
// image bytes enter this context; one immutable origin per accepted input.
const { AsyncLocalStorage } = require("node:async_hooks");
const storage = new AsyncLocalStorage();
let sequence = 0;
const sources = new Set(["voice", "text", "camera", "screen", "system"]);
function clean(value) {
  const result = {};
  for (const key of ["interactionId", "goalId", "goalRevision"])
    if (
      Number.isSafeInteger(value?.[key]) &&
      value[key] > 0 &&
      value[key] <= 1e9
    )
      result[key] = value[key];
  if (sources.has(value?.interactionSource))
    result.interactionSource = value.interactionSource;
  if (Array.isArray(value?.relatedInteractionIds)) {
    const ids = [...new Set(value.relatedInteractionIds.slice(0, 6))].filter(
      (id) =>
        Number.isSafeInteger(id) &&
        id > 0 &&
        id <= 1e9 &&
        id !== result.interactionId,
    );
    if (ids.length) result.relatedInteractionIds = Object.freeze(ids);
  }
  return result;
}
function current() {
  return clean(storage.getStore());
}
function create(source) {
  return Object.freeze({
    interactionId: ++sequence,
    interactionSource: sources.has(source) ? source : "text",
  });
}
function run(value, fn) {
  return storage.run(Object.freeze(clean(value)), fn);
}
function bind(fn, value = current()) {
  const captured = Object.freeze(clean(value));
  return (...args) => run(captured, () => fn(...args));
}
// Caption bursts may be spoken together. Keep the primary origin plus a
// bounded list of joined origins rather than silently blaming the last input.
function merge(values) {
  const origins = values
    .slice(0, 6)
    .map(clean)
    .filter((v) => v.interactionId);
  if (!origins.length) return {};
  return Object.freeze(
    clean({
      ...origins[0],
      relatedInteractionIds: origins.flatMap((v) => [
        v.interactionId,
        ...(v.relatedInteractionIds || []),
      ]),
    }),
  );
}
function goal(token) {
  if (!storage.getStore()) return;
  storage.enterWith(
    Object.freeze({
      ...current(),
      ...clean({ goalId: token?.goalId, goalRevision: token?.revision }),
    }),
  );
}
function callbacks(callbacks, fallback = () => undefined) {
  const wrapped = { ...callbacks };
  for (const name of [
    "begin",
    "caption",
    "speculate",
    "final",
    "empty",
    "segment",
    "recovered",
    "issue",
  ]) {
    if (typeof callbacks[name] !== "function") continue;
    wrapped[name] = (...args) => {
      const metrics = args.find(
        (v) => v && typeof v === "object" && v.interactionTrace,
      );
      const trace = metrics?.interactionTrace || fallback();
      return trace
        ? run(trace, () => callbacks[name](...args))
        : callbacks[name](...args);
    };
  }
  return wrapped;
}
module.exports = { create, current, run, bind, merge, goal, callbacks };
