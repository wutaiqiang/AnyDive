// Process-local, single-use handoff. It never contains input batches or frames.
// Only a successful explicit schedule can issue a ticket; every continuation
// re-enters Pilot's normal fresh-capture, authority and effect barriers.
const tickets = new WeakMap();
function readiness(pilot, goal, speaker, until) {
  const bus = pilot.harness;
  if (speaker?.role !== "owner") return "schedule-owner";
  if (goal?.status !== "paused") return "schedule-goal";
  if (pilot.env.ownerInputPending?.(speaker.id)) return "schedule-user-input";
  if (
    pilot.env.visualEnabled?.() === false ||
    pilot.env.controlAllowed?.() === false ||
    (pilot.env.call?.() && !pilot.desktopAssist(speaker)) ||
    pilot.env.preview?.() === true
  )
    return "schedule-permission";
  if (bus.input.blocked) return "schedule-input-busy";
  if (goal.pendingQuestion) return "schedule-question";
  if (goal.blockers.some((row) => !row.resolved)) return "schedule-blocked";
  if (bus.effects.unresolved("desktop", goal.id).length)
    return "schedule-effect";
  if (performance.now() >= until) return "schedule-budget";
  const last = pilot.taskMemory?.executionCycle?.rows?.at(-1);
  if (
    last &&
    [
      "prepared",
      "pending",
      "interrupted",
      "not-achieved",
      "not-dispatched",
    ].includes(last.status)
  )
    return "schedule-review";
  const interrupted = pilot.taskMemory?.lastInterrupted;
  if (
    interrupted &&
    !(last?.status === "verified" && last.frame >= interrupted.frame)
  )
    return "schedule-review";
  return null;
}
function report(pilot, goal, reason, status = "paused") {
  pilot.env.diagnose?.("goal", {
    operation: "handoff",
    status,
    reason,
    goalId: goal?.id,
    revision: goal?.revision,
  });
}
function prepare(pilot, { intent, speaker, budget }) {
  const bus = pilot.harness;
  const goal = bus.goalCurrent("desktop");
  const reason =
    bus.intentCurrent("desktop") !== intent || intent?.controller.signal.aborted
      ? "schedule-superseded"
      : budget.remaining <= 0
        ? "schedule-budget"
        : readiness(pilot, goal, speaker, budget.until);
  if (reason) {
    report(pilot, goal, reason);
    return null;
  }
  const ticket = Object.freeze({});
  tickets.set(ticket, {
    pilot,
    intent,
    token: bus.goalToken("desktop"),
    sources: JSON.stringify(bus.work.sources),
    epoch: pilot.continuationEpoch || 0,
    speakerId: speaker.id,
    budget: { remaining: budget.remaining - 1, until: budget.until },
  });
  return ticket;
}
async function follow(pilot, ticket) {
  const saved = tickets.get(ticket);
  tickets.delete(ticket);
  if (!saved || saved.pilot !== pilot) return false;
  // Let native cleanup and already queued user input run first. No fixed delay
  // for the sake of appearing asynchronous, and no polling loop.
  await new Promise((resolve) => setImmediate(resolve));
  const bus = pilot.harness;
  const goal = bus.goalCurrent("desktop");
  const actor = pilot.speaker(pilot.env.speaker || { role: "owner" });
  const superseded =
    pilot.run ||
    bus.intentCurrent("desktop") !== saved.intent ||
    saved.intent?.controller.signal.aborted ||
    (pilot.continuationEpoch || 0) !== saved.epoch ||
    goal?.id !== saved.token.goalId ||
    goal.revision !== saved.token.revision;
  const reason = superseded
    ? "schedule-superseded"
    : JSON.stringify(bus.work.sources) !== saved.sources
      ? "schedule-source"
      : actor.id !== saved.speakerId
        ? "schedule-owner"
        : bus.input.active || bus.input.queue.length
          ? "schedule-input-busy"
          : readiness(pilot, goal, actor, saved.budget.until);
  report(pilot, goal, reason || undefined, reason ? "paused" : "active");
  if (reason) {
    // Never let an old callback end a newer user turn. If only the source or
    // permission changed, settle our UI without restarting the task.
    if (
      !pilot.run &&
      bus.intentCurrent("desktop") === saved.intent &&
      goal?.id === saved.token.goalId &&
      goal.revision === saved.token.revision &&
      !saved.intent?.controller.signal.aborted
    )
      pilot.c.done(pilot.c.translate("Paused · Resume or add instructions"), {
        kind: "status",
        state: "paused",
      });
    return false;
  }
  const intent = bus.intent("继续", {
    scope: "desktop",
    source: "continuation",
    goalId: goal.id,
  });
  try {
    await pilot.ask("继续", { continuationBudget: saved.budget });
    return true;
  } catch (error) {
    pilot.env.diagnose?.("goal", {
      operation: "handoff",
      status: "paused",
      ...require("../diagnostics").errorFields(error),
    });
    if (
      bus.intentCurrent("desktop") === intent &&
      !intent.controller.signal.aborted &&
      bus.goalId("desktop") === goal.id
    ) {
      pilot.pause();
      pilot.run = null;
      pilot.c.done(pilot.c.translate("Paused · Resume or add instructions"), {
        kind: "status",
        state: "paused",
      });
    }
    return false;
  }
}
module.exports = { prepare, follow };
