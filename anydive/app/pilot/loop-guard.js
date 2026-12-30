// The planner chooses one batch per screenshot. When it repeats the same
// batch on an unchanged screen, the previous attempt had no visible effect:
// exclude the method and hand recovery its evidence (not a task-stop signal).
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
      ...(/^[a-f0-9]{32}$/u.test(s.controlIdentity || "") && {
        controlIdentity: s.controlIdentity,
      }),
    }));
}

// Same actions with a small coordinate jitter count as the same batch.
function same(a, b) {
  if (!a.length || a.length !== b.length) return false;
  return a.every((s, i) => {
    const t = b[i];
    const controlBound = !!(s.controlIdentity && t.controlIdentity);
    const action = (v) => (v === "hotkey" ? "press" : v);
    if (
      action(s.action) !== action(t.action) ||
      (!(
        controlBound &&
        (s.action === "activate" ||
          require("./focus-navigation").isFocusNavigation(s))
      ) &&
        s.text !== t.text) ||
      s.dy !== t.dy ||
      s.dx !== t.dx
    )
      return false;
    if (controlBound) return s.controlIdentity === t.controlIdentity;
    if (s.x === undefined || t.x === undefined)
      return s.x === t.x && s.y === t.y;
    return Math.abs(s.x - t.x) <= 12 && Math.abs(s.y - t.y) <= 10;
  });
}

function pointer(steps) {
  const click = steps.find(
    (step) =>
      ["click", "double", "right"].includes(step.action) &&
      step.x !== undefined &&
      step.y !== undefined,
  );
  return click ? { x: click.x, y: click.y } : null;
}

function nearClick(a, b) {
  return !!a && !!b && Math.abs(a.x - b.x) <= 40 && Math.abs(a.y - b.y) <= 35;
}

function batchGuard() {
  let last = null;
  const history = [];
  const corrected = new Set();
  let foreground;
  const guard = (steps, digest, view, grounding, correction) => {
    const next = keys(steps);
    if (!next.length) return null;
    const click = pointer(next);
    const screenMatches = (entry) =>
      entry.digest === digest ||
      (view &&
        entry.view &&
        view.length === entry.view.length &&
        diffScore(view, entry.view) < 1.5);
    const remember = (entry) => {
      history.push(entry);
      if (history.length > 8) history.shift();
      last = entry;
    };
    // The independent navigation lane owns its bounded retry budget. Do not
    // veto its fresh same-target correction merely because the first click
    // was already centered or the headline box is wider than 160 units.
    // Other actions and attempts still pass through the original loop guard.
    if (correction && !corrected.has(`eye:${correction.effect}`)) {
      corrected.add(`eye:${correction.effect}`);
      remember({
        keys: next,
        digest,
        view,
        repeats: 0,
        click,
        target: { label: correction.label.toLowerCase(), role: "navigation" },
      });
      return null;
    }
    // The exact screenshot hash changes on hover/cursor noise; a tiny sampled
    // difference is still the same screen for the purpose of detecting a loop.
    const sameScreen = last && screenMatches(last);
    // One evidence-bound border correction, not a general repeat allowance.
    // It is only for the same navigation control on an unchanged fresh frame,
    // with a newly corroborated interior point. Submissions, toggles, unknown
    // targets and multi-action batches keep the original repeat guard.
    const label =
      typeof grounding?.label === "string"
        ? grounding.label.trim().toLowerCase()
        : "";
    const box = grounding?.box;
    const validBox =
      Array.isArray(box) &&
      box.length === 4 &&
      box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) &&
      box[2] > box[0] &&
      box[3] > box[1] &&
      box[2] - box[0] <= 160 &&
      box[3] - box[1] <= 80;
    if (
      sameScreen &&
      (Boolean(digest) || Boolean(view?.length && last.view?.length)) &&
      steps.length === 1 &&
      next.length === 1 &&
      next[0].action === "click" &&
      !steps[0].deletion &&
      last.keys.length === 1 &&
      last.keys[0].action === "click" &&
      last.target?.label === label &&
      last.target.role === "navigation" &&
      grounding?.role === "navigation" &&
      grounding.votes >= 2 &&
      grounding.targetVotes >= 2 &&
      grounding.confidence >= 0.85 &&
      validBox &&
      label &&
      !corrected.has(label) &&
      !/send|submit|delete|pay|buy|transfer|confirm|发送|提交|删除|支付|购买|转账|确认/iu.test(
        label,
      )
    ) {
      const old = last.click;
      const inset = Math.min(4, (box[2] - box[0]) / 4, (box[3] - box[1]) / 4);
      const atEdge =
        old &&
        old.x >= box[0] - 3 &&
        old.x <= box[2] + 3 &&
        old.y >= box[1] - 3 &&
        old.y <= box[3] + 3 &&
        (old.x < box[0] + inset ||
          old.x > box[2] - inset ||
          old.y < box[1] + inset ||
          old.y > box[3] - inset);
      const centered =
        click &&
        Math.abs(click.x - (box[0] + box[2]) / 2) <= 1 &&
        Math.abs(click.y - (box[1] + box[3]) / 2) <= 1;
      if (
        atEdge &&
        centered &&
        Math.hypot(click.x - old.x, click.y - old.y) >= 4 &&
        nearClick(old, click)
      ) {
        corrected.add(label);
        remember({
          keys: next,
          digest,
          view,
          repeats: 0,
          click,
          target: { label, role: grounding.role },
        });
        return null;
      }
    }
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
      remember({
        keys: next,
        digest,
        view,
        repeats: earlier.repeats,
        click,
      });
      return result;
    }
    // The same target clicked again in a later batch: the screen may have
    // changed in between (a search field opened, text was typed), so pixel
    // similarity is not enough. Count nearby clicks across the recent
    // batches and stop retrying one control, whatever else the batch says.
    if ((view || digest) && click) {
      const near = history.filter(
        (entry) =>
          nearClick(entry.click, click) &&
          // Without a sampled view, only an identical frame establishes no
          // progress; a genuinely changed frame may require the same button.
          (view || entry.digest === digest),
      );
      if (near.length >= 2) return { pause: true, nearby: true };
      if (near.length === 1) {
        remember({ keys: next, digest, view, repeats: 0, click });
        return { replan: true, nearby: true };
      }
    }
    remember({
      keys: next,
      digest,
      view,
      repeats: 0,
      click,
      target:
        label && steps.length === 1 && !steps[0].deletion
          ? { label, role: grounding?.role }
          : null,
    });
    return null;
  };
  guard.observeForeground = (app) => {
    if (typeof app !== "string" || !app.trim()) return;
    if (foreground && foreground !== app) {
      const preparation = (entry) =>
        entry?.keys.length === 1 &&
        ["switch", "open", "focus"].includes(entry.keys[0].action);
      for (let i = history.length - 1; i >= 0; i--)
        if (preparation(history[i])) history.splice(i, 1);
      if (preparation(last)) last = null;
    }
    foreground = app;
  };
  guard.verified = (result, steps) => {
    const next = keys(steps);
    if (
      result?.status !== "verified" ||
      !result.evidence ||
      !(result.observedFrame > result.frame) ||
      !next.length
    )
      return;
    // A successful click is not a failed method. Keep it guarded immediately
    // afterwards; retire it only when a DIFFERENT input has independently
    // advanced the task (e.g. another draft is now visibly prepared). This
    // permits reusing Send for new content without letting an uncertain send,
    // changed pixels, an observe, or rephrased expectation erase its receipt.
    for (let i = history.length - 1; i >= 0; i--) {
      const entry = history[i];
      if (entry.verified && !same(entry.keys, next)) history.splice(i, 1);
      else if (same(entry.keys, next)) entry.verified = true;
    }
    if (last && !history.includes(last)) last = history.at(-1) || null;
  };
  return guard;
}

module.exports = { batchGuard, keys, same, nearClick };
