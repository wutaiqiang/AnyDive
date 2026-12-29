// Trusted local adapter for one narrow postcondition: a dispatched app
// open/switch reached the requested foreground application. This does not
// verify messages, payments, page loads, or arbitrary changed pixels.
const { appMatch } = require("./task-state");
const path = require("node:path");
const { browserFor, readActiveTab, normalizeUrl } = require("../browser-tabs");
const { abortable } = require("../visual-lanes");

const pageAddress = (value) => normalizeUrl(value, { preserveFragment: true });

// Native tab identity is read only while the SAME external browser remains
// frontmost. This proves the address, not HTTP load success or article content.
async function foregroundPage(
  driver,
  ownPid,
  { signal, read = readActiveTab } = {},
) {
  signal?.throwIfAborted();
  const before = foregroundIdentity(driver, ownPid);
  if (!before || !browserFor(before.name, before.bundle)) return null;
  const bounded = AbortSignal.any(
    [signal, AbortSignal.timeout(400)].filter(Boolean),
  );
  let tab;
  try {
    tab = await abortable(
      Promise.resolve().then(() => {
        bounded.throwIfAborted();
        return read({
          bundlePath: before.bundle,
          timeout: 350,
          preserveFragment: true,
        });
      }),
      bounded,
    );
  } catch {
    signal?.throwIfAborted();
    return null;
  }
  signal?.throwIfAborted();
  const after = foregroundIdentity(driver, ownPid);
  const url = pageAddress(tab?.url);
  return url && after?.pid === before.pid && after.bundle === before.bundle
    ? { ...after, url }
    : null;
}

// The contextual app label may remember the last external app while AnyDive
// owns focus. That is useful to plan, but is not foreground proof. This
// adapter deliberately has no previous-app or cached-frame fallback.
function foregroundApplication(driver, ownPid) {
  return foregroundIdentity(driver, ownPid)?.name || null;
}
function foregroundIdentity(driver, ownPid) {
  try {
    const pid = driver.active?.();
    if (!Number.isInteger(pid) || pid <= 0 || pid === ownPid) return null;
    const bundle = driver.bundlePath?.(pid);
    if (driver.active?.() !== pid) return null;
    return typeof bundle === "string" && bundle
      ? { pid, bundle, name: path.basename(bundle, ".app") }
      : null;
  } catch {
    return null;
  }
}

function reconcileForeground(bus, token, app, ids, identity) {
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
    if (result) {
      if (identity?.name === app)
        bus.effects.recordForeground(row.id, identity);
      verified.push(result);
    }
  }
  return verified;
}

function reconcilePage(bus, token, page, ids) {
  const url = pageAddress(page?.url);
  const goal = token && bus.goalCurrent(token.scope);
  if (
    !url ||
    !Number.isInteger(page?.pid) ||
    page.pid <= 0 ||
    !page.bundle ||
    token?.scope !== "desktop" ||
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
    if (
      row.scope !== token.scope ||
      row.goalId !== token.goalId ||
      row.revision !== token.revision ||
      row.state !== "dispatched" ||
      row.expectation?.kind !== "page-address" ||
      pageAddress(row.expectation.target) !== url
    )
      continue;
    const result = bus.effects.reconcile(row.id, {
      state: "verified",
      evidence: {
        type: "observation",
        effectId: row.id,
        at: bus.effects.clock(),
        detail:
          "The requested address was read from the active tab of the current foreground browser. Page loading/content are not verified.",
      },
    });
    if (result) verified.push(result);
  }
  return verified;
}

// Cheap verifier for ONE explicit app transition. Reuses the SAME effect
// receipt as the hand; never infers success from dispatch, changed pixels or
// an old foreground label. This is only app focus, not page/content/sending.
function foregroundStepEvidence(bus, token, { ids, frame, target, app } = {}) {
  const goal = token && bus.goalCurrent(token.scope);
  if (
    token?.scope !== "desktop" ||
    goal?.id !== token.goalId ||
    goal.revision !== token.revision ||
    goal.status !== "active" ||
    !Number.isSafeInteger(frame) ||
    !target ||
    !app ||
    !Array.isArray(ids) ||
    ids.length !== 1 ||
    appMatch(target, app) !== true
  )
    return null;
  const row = bus.effects.get(ids[0]);
  if (
    row?.scope !== token.scope ||
    row.goalId !== token.goalId ||
    row.revision !== token.revision ||
    row.frame !== frame ||
    row.state !== "verified" ||
    row.expectation?.kind !== "foreground" ||
    row.expectation.target !== target ||
    row.evidence?.type !== "observation"
  )
    return null;
  return {
    outcome: "verified",
    evidence: row.evidence.detail,
    evidenceSource: "native-foreground",
  };
}

module.exports = {
  foregroundApplication,
  foregroundIdentity,
  reconcileForeground,
  foregroundPage,
  reconcilePage,
  foregroundStepEvidence,
};
