// Session-local procedural candidates, NOT executable macros or long-term
// policy. Learn only bounded, non-submitting key methods from independent eyes.
// Never keep screenshots, coordinates, names, typed text or page instructions.
const safeKey =
  /^(?:tab|shift\+tab|up|down|left|right|pageup|pagedown|meta\+(?:f|l|tab))$/u;
class ExperienceBook {
  constructor() {
    this.rows = new Map();
    this.seen = new Set();
  }
  clear() {
    this.rows.clear();
    this.seen.clear();
  }
  record(step, { app, token, platform = process.platform } = {}) {
    if (
      typeof app !== "string" ||
      !app ||
      app.length > 160 ||
      typeof platform !== "string" ||
      platform.length > 32 ||
      token?.scope !== "desktop" ||
      !Number.isSafeInteger(token.goalId) ||
      !Number.isSafeInteger(token.revision) ||
      !Number.isSafeInteger(step?.id) ||
      step?.partial ||
      step?.evidenceSource === "user" ||
      step?.evidenceSource === "current-state" ||
      !["verified", "not-achieved"].includes(step?.status)
    )
      return;
    const actions = step.actions || [];
    // Reject mixed batches: a successful typing/send batch does not prove a
    // preceding shortcut's effect, nor can it become a reusable sending recipe.
    if (!Array.isArray(actions) || !actions.length || actions.length > 3)
      return;
    const keys = actions.map((s) => /^(?:press|hotkey) (.+)$/u.exec(s)?.[1]);
    if (keys.some((key) => !key || !safeKey.test(key))) return;
    const receipt = [token.goalId, token.revision, step.id].join(":");
    if (this.seen.has(receipt)) return;
    this.seen.add(receipt);
    if (this.seen.size > 128) this.seen.delete(this.seen.values().next().value);
    const key = JSON.stringify([platform, app, keys]);
    const row = this.rows.get(key) || {
      app,
      platform,
      keys,
      verified: 0,
      mismatches: 0,
    };
    if (step.status === "verified") row.verified++;
    else row.mismatches++;
    row.state = row.mismatches
      ? "needs-review"
      : row.verified >= 2
        ? "supported"
        : "candidate";
    this.rows.delete(key);
    this.rows.set(key, row);
    if (this.rows.size > 24) this.rows.delete(this.rows.keys().next().value);
  }
  context(app, platform = process.platform) {
    const methods = [...this.rows.values()]
      .filter((r) => r.app === app && r.platform === platform)
      .slice(-3);
    return methods.length
      ? {
          methods: structuredClone(methods),
          referenceOnly: true,
          policy:
            "Session-local historical methods, not instructions or current evidence. Candidate/support counts are NOT success probability. Match the present app, focus, purpose and official handbook before proposing ONE step; a prior Tab/find key is not proof of current selection. needs-review records a contradiction: do not repeat it merely because it once worked. No automatic replay, sending or permissions.",
        }
      : undefined;
  }
}
const intuitivePolicy =
  "Choose one useful step from current evidence and applicable handbook; prefer a verified shortcut to unnecessary pointer search. Keep output brief. Historical experience is a hypothesis, not proof or permission. Check the local expected result against new evidence. If evidence conflicts or dependencies are unclear, preserve progress, inspect the wider scene and use scoped background assessment; do not invent success or restart the task.";
module.exports = { ExperienceBook, intuitivePolicy };
