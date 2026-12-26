// Trusted local adapter for one narrow postcondition: a dispatched app
// open/switch reached the requested foreground application. This does not
// verify messages, payments, page loads, or arbitrary changed pixels.
const { appMatch } = require("./task-state");
const path = require("node:path");

// The contextual app label may remember the last external app while AnyDive
// owns focus. That is useful to plan, but is not foreground proof. This
// adapter deliberately has no previous-app or cached-frame fallback.
function foregroundApplication(driver, ownPid) {
  try {
    const pid = driver.active?.();
    if (!Number.isInteger(pid) || pid <= 0 || pid === ownPid) return null;
    const bundle = driver.bundlePath?.(pid);
    if (driver.active?.() !== pid) return null;
    return typeof bundle === "string" && bundle
      ? path.basename(bundle, ".app")
      : null;
  } catch {
    return null;
  }
}

function reconcileForeground(bus, token, app, ids) {
  if (!token || token.scope !== "desktop" || !app) return [];
  const goal = bus.goalCurrent(token.scope);
  if (
    goal?.id !== token.goalId ||
    goal.revision !== token.revision ||
    goal.status !== "active"
  )
    return [];
  const rows = Array.isArray(ids)
    ? ids.map((id) => bus.effects.get(id)).filter(Boolean)
    : bus.effects.dispatched(token.scope, token.goalId);
  const verified = [];
  for (const row of rows) {
    // Never auto-clear an interrupted/unknown operation or a prior lifetime.
    if (
      row.scope !== token.scope ||
      row.goalId !== token.goalId ||
      row.revision !== token.revision ||
      row.state !== "dispatched" ||
      row.expectation?.kind !== "foreground" ||
      appMatch(row.expectation.target, app) !== true
    )
      continue;
    const result = bus.effects.reconcile(row.id, {
      state: "verified",
      evidence: {
        type: "observation",
        effectId: row.id,
        at: bus.effects.clock(),
        detail:
          "The requested application was observed in the foreground after dispatch.",
      },
    });
    if (result) verified.push(result);
  }
  return verified;
}

module.exports = { foregroundApplication, reconcileForeground };
