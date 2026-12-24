// The planner chooses one batch per screenshot. When it repeats the same
// batch on an unchanged screen, the previous attempt had no visible effect:
// skip the repeat once with a hint, then pause instead of looping.
const { diffScore } = require("../freefall/change");
const passive = new Set(["observe", "inspect", "sleep", "wait", "display"]);

function keys(steps) {
  return (Array.isArray(steps) ? steps : [])
    .filter((s) => s && !passive.has(s.action))
    .map((s) => ({
      action: s.action,
      x: Number.isFinite(s.x) ? s.x : undefined,
      y: Number.isFinite(s.y) ? s.y : undefined,
      text: typeof s.text === "string" ? s.text : undefined,
      dy: s.action === "scroll" ? s.dy : undefined,
      dx: s.action === "scroll" ? (s.dx ?? 0) : undefined,
    }));
}

// Same actions with a small coordinate jitter count as the same batch.
function same(a, b) {
  if (!a.length || a.length !== b.length) return false;
  return a.every((s, i) => {
    const t = b[i];
    if (
      s.action !== t.action ||
      s.text !== t.text ||
      s.dy !== t.dy ||
      s.dx !== t.dx
    )
      return false;
    if (s.x === undefined || t.x === undefined)
      return s.x === t.x && s.y === t.y;
    return Math.abs(s.x - t.x) <= 12 && Math.abs(s.y - t.y) <= 10;
  });
}

function batchGuard() {
  let last = null;
  return (steps, digest, view) => {
    const next = keys(steps);
    if (!next.length) return null;
    // The exact screenshot hash changes on hover/cursor noise; a tiny sampled
    // difference is still the same screen for the purpose of detecting a loop.
    const sameScreen =
      last &&
      (last.digest === digest ||
        (view &&
          last.view &&
          view.length === last.view.length &&
          diffScore(view, last.view) < 1.5));
    if (sameScreen && same(next, last.keys)) {
      last.repeats += 1;
      return last.repeats >= 2 ? { pause: true } : { replan: true };
    }
    last = { keys: next, digest, view, repeats: 0 };
    return null;
  };
}

module.exports = { batchGuard, keys, same };
