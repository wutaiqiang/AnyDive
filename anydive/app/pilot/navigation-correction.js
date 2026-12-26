// Internal eye -> hand authority. A model cannot mint this from a tool call:
// it requires a DISPATCH receipt and the independent review of this frame.
// It grants one navigation-only correction, never general repeated input.
function navigationCorrection(effect, attempts, frame, steps, grounding) {
  const step = steps?.[0],
    box = grounding?.box;
  if (
    !effect ||
    attempts !== 1 ||
    effect.outcome !== "still-list" ||
    !Number.isInteger(effect.dispatchedFrame) ||
    !Number.isInteger(frame) ||
    effect.dispatchedFrame >= frame ||
    effect.observedFrame !== frame ||
    !Array.isArray(steps) ||
    steps.length !== 1 ||
    step?.action !== "click" ||
    step.deletion ||
    grounding?.role !== "navigation" ||
    !grounding.label ||
    grounding.label !== effect.label ||
    !(grounding.votes >= 2) ||
    !(grounding.targetVotes >= 2) ||
    !(grounding.confidence >= 0.85) ||
    /send|submit|delete|pay|buy|transfer|confirm|发送|提交|删除|支付|购买|转账|确认/iu.test(
      grounding.label,
    ) ||
    !Array.isArray(box) ||
    box.length !== 4 ||
    !box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) ||
    box[2] <= box[0] ||
    box[3] <= box[1] ||
    !(step.x > box[0] && step.x < box[2] && step.y > box[1] && step.y < box[3])
  )
    return null;
  return Object.freeze({
    effect: effect.dispatchedFrame,
    frame,
    label: effect.label,
  });
}
module.exports = { navigationCorrection };
