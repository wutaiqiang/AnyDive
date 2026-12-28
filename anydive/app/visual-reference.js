// The locator is a reader of the SAME scoped conversation as the planner.
// No coordinate cache or second memory store: a past marker names a referent,
// never a present target, live overlay handle or permission to operate it.
const { turnContext } = require("./pilot/turn-context");
const { validBox } = require("./visual-hint");
const { clean } = require("./control-history");
const { goalReference } = require("./pilot/goal-reference");

function captureVisualReference(store, { request, scope, speaker, goal, key }) {
  const generation = store.generation;
  goal = goalReference(goal);
  let recorded = false;
  return {
    // The shortcut must observe the same encrypted restore barrier as Pilot.
    // Recording before load finishes increments serial and discards history.
    ready: store.ready,
    context() {
      if (generation !== store.generation) return undefined;
      return turnContext({
        conversation: store.context(request, null, { scope, speaker }),
        scope,
        speaker,
        key,
      }).conversation;
    },
    record({ source, target, label, box, frameTime, state, purpose }) {
      if (
        recorded ||
        generation !== store.generation ||
        speaker?.role !== "owner" ||
        goal?.scope !== scope ||
        !["screen", "camera"].includes(source) ||
        !["dispatched", "rendered"].includes(state) ||
        !validBox(box) ||
        !Number.isFinite(frameTime)
      )
        return false;
      const text = (value, limit) =>
        typeof value === "string" ? clean(value, key).slice(0, limit) : "";
      const answer = JSON.stringify({
        capability: "visual_hint",
        source,
        target: text(target, 160),
        label: text(label, 160),
        state,
        referenceOnly: true,
        ...(["locate", "guide", "compare", "verify"].includes(purpose) && {
          purpose,
        }),
        box: [...box],
        coordinateSpace: "normalized_1000",
        frameTime,
        policy:
          "Past marker receipt, not current visibility or action permission. Re-locate on a fresh frame. Expiry does not mean the mark never existed.",
      });
      recorded = store.recordEffect(request, answer, {
        generation,
        key,
        speakerIdentity: speaker,
        goal,
      });
      return recorded;
    },
  };
}

module.exports = { captureVisualReference };
