// Local scheduling preferences, never model payload fields. A request keeps
// its deadline once started; changing settings affects subsequent requests.
const defaults = Object.freeze({ requestSeconds: 90, visualSeconds: 0 });
const limits = Object.freeze({
  requestSeconds: [5, 300],
  visualSeconds: [1, 60],
});
let read = () => defaults;
function valid(key, value) {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    ((key === "visualSeconds" && value === 0) ||
      (value >= limits[key][0] && value <= limits[key][1]))
  );
}
function normalize(value) {
  return Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => [
      key,
      valid(key, value?.[key]) ? value[key] : fallback,
    ]),
  );
}
function validate(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(defaults).some((key) => !valid(key, value[key]))
  )
    throw Error(
      "Use 5–300 seconds for model requests and 0 (Auto) or 1–60 seconds for visual requests.",
    );
  return normalize(value);
}
function configure(reader) {
  read = typeof reader === "function" ? reader : () => defaults;
}
function current() {
  return normalize(read());
}
function requestMs() {
  return Math.round(current().requestSeconds * 1000);
}
function visualMs(fallback) {
  return current().visualSeconds
    ? Math.round(current().visualSeconds * 1000)
    : fallback;
}
function visualAgeMs(fallback) {
  // Keep original acquisition timestamps. A longer read is not a fresh frame
  // or a reason to loosen source/Goal/motion matching before acting.
  return Math.max(fallback, visualMs(0) ? visualMs(0) + 500 : 0);
}
function stepTotalMs() {
  return visualMs(0) ? Math.max(visualMs(0) * 1.5, visualMs(0) + 4000) : 12000;
}
module.exports = {
  defaults,
  limits,
  normalize,
  validate,
  configure,
  current,
  requestMs,
  visualMs,
  visualAgeMs,
  stepTotalMs,
};
