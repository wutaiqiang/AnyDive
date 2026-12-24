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
  const history = [];
  return (steps, digest, view) => {
    const next = keys(steps);
    if (!next.length) return null;
    const screenMatches = (entry) =>
      entry.digest === digest ||
      (view &&
        entry.view &&
        view.length === entry.view.length &&
        diffScore(view, entry.view) < 1.5);
    // The exact screenshot hash changes on hover/cursor noise; a tiny sampled
    // difference is still the same screen for the purpose of detecting a loop.
    const sameScreen = last && screenMatches(last);
    if (sameScreen && same(next, last.keys)) {
      last.repeats += 1;
      return last.repeats >= 2 ? { pause: true } : { replan: true };
    }
    // Alternating batches (click → inspect → click on the same target) never
    // match their immediate predecessor. Look further back so a looping plan
    // cannot dodge the guard by interleaving an observe.
    const earlier = history.find(
      (entry) => screenMatches(entry) && same(entry.keys, next),
    );
    if (earlier) {
      earlier.repeats += 1;
      const result = earlier.repeats >= 2 ? { pause: true } : { replan: true };
      history.push({ keys: next, digest, view, repeats: earlier.repeats });
      if (history.length > 4) history.shift();
      last = { keys: next, digest, view, repeats: earlier.repeats };
      return result;
    }
    // A single click that keeps landing near the same spot across batches is
    // also a loop, even when the screen (for example a playing video) moves.
    const single = !!view && next.length === 1 && next[0].action === "click";
    if (single && next[0].x !== undefined) {
      const near = history.filter(
        (entry) =>
          entry.keys.length === 1 &&
          entry.keys[0].action === "click" &&
          entry.keys[0].x !== undefined &&
          Math.abs(entry.keys[0].x - next[0].x) <= 40 &&
          Math.abs(entry.keys[0].y - next[0].y) <= 35,
      );
      if (near.length >= 2) return { pause: true, nearby: true };
      if (near.length === 1) {
        history.push({ keys: next, digest, view, repeats: 0 });
        if (history.length > 4) history.shift();
        last = { keys: next, digest, view, repeats: 0 };
        return { replan: true, nearby: true };
      }
    }
    last = { keys: next, digest, view, repeats: 0 };
    history.push({ keys: next, digest, view, repeats: 0 });
    if (history.length > 4) history.shift();
    return null;
  };
}

module.exports = { batchGuard, keys, same };
