// A fresh but very early screenshot is not a failed browser navigation.
// This policy grants only a bounded re-observation, NEVER success or replay.
const { sendsInput } = require("./execute");
const { knownBrowser, normalizeChord } = require("./action-semantics");
const EARLY_MS = 800;
const WINDOW_MS = 4000;
const MAX_REOBSERVATIONS = 2;

function settlementDelay(
  ticket,
  result,
  { app, now = performance.now() } = {},
) {
  const p = ticket.pending;
  if (
    !knownBrowser(app) ||
    !ticket.fresh ||
    ticket.partial ||
    ticket.reconciling ||
    ticket.contentOnly ||
    !p?.steps ||
    !Number.isFinite(p.boundary?.at) ||
    !Number.isFinite(ticket.observedAt) ||
    result.outcome === "verified" ||
    result.unavailable ||
    result.timedOut ||
    result.clarification ||
    result.readiness === "failed" ||
    result.effect?.kind === "submission" ||
    result.effect?.target === "mismatched" ||
    (p.row.settlementObservations || 0) >= MAX_REOBSERVATIONS
  )
    return null;
  const inputs = p.steps.filter(sendsInput);
  if (inputs.some((step) => step.deletion)) return null;
  const navigation =
    (inputs.length === 1 && inputs[0].action === "open_url") ||
    (inputs.length === 3 &&
      /^(?:meta|ctrl)\+(?:l|t)$/u.test(normalizeChord(inputs[0])) &&
      ["type", "paste"].includes(inputs[1].action) &&
      /^https?:\/\/\S+$/iu.test(inputs[1].text) &&
      normalizeChord(inputs[2]) === "enter") ||
    (inputs.length === 1 &&
      /^(?:meta|ctrl)\+r$/u.test(normalizeChord(inputs[0]))) ||
    (inputs.length === 1 &&
      result.readiness === "loading" &&
      (inputs[0].action === "click" ||
        (inputs[0].action === "activate" && /^link:/iu.test(inputs[0].text))));
  if (!navigation) return null;
  // An explicit relative wait AFTER the last input already paid this grace.
  // Absolute deadlines are not durations and must not be added here.
  const lastInput = p.steps.findLastIndex(sendsInput);
  const waited = p.steps
    .slice(lastInput + 1)
    .reduce(
      (ms, step) =>
        ms + (["sleep", "observe"].includes(step.action) ? step.ms || 0 : 0),
      0,
    );
  const capturedAge = ticket.observedAt - p.boundary.at + waited;
  const elapsed = now - p.boundary.at + waited;
  if (
    capturedAge < 0 ||
    elapsed >= WINDOW_MS ||
    (capturedAge >= EARLY_MS && result.readiness !== "loading")
  )
    return null;
  const remaining = require("./review-budget").stepReviewBudget(p, now);
  const delay = capturedAge < EARLY_MS ? Math.max(0, EARLY_MS - elapsed) : 300;
  if (remaining <= delay || elapsed + delay >= WINDOW_MS) return null;
  return delay;
}

module.exports = { settlementDelay };
