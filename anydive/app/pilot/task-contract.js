// Intent is a proposal, not permission. Reconcile its lifecycle with the
// scoped task's requested outcomes before creating any eye/hand/mouth work.
// No game names, news phrases or action-word matching belong here.
function reconcileTurn(review, prior) {
  if (review?.mode !== "action") return review;
  const value = { ...review };
  if (["continue", "modify"].includes(value.operation)) {
    const differentOutput =
      value.replyMode && value.replyMode !== prior?.replyMode;
    const differentEnd =
      value.completion &&
      prior?.completion &&
      JSON.stringify(value.completion) !== JSON.stringify(prior.completion);
    if (value.operation === "continue" && (differentOutput || differentEnd))
      value.operation = "new";
    else if (!value.replyMode && prior?.replyMode)
      value.replyMode = prior.replyMode;
  }
  // An atomic movement/player-state expectation cannot close a task which
  // also owes output. Preserve the whole-task reviewer for compound work.
  if (value.replyMode) delete value.completion;
  return value;
}
function bindContract(memory, token, review = {}, operation) {
  const old = memory.taskContract;
  const same = old?.goalId === token?.goalId && old?.scope === token?.scope;
  const inherited =
    same && ["continue", "modify"].includes(operation) ? old : {};
  const contract = {
    ...(token || {}),
    ...(inherited.replyMode && { replyMode: inherited.replyMode }),
    ...(inherited.completion && {
      completion: structuredClone(inherited.completion),
    }),
    ...(review.replyMode && { replyMode: review.replyMode }),
    ...(review.completion && {
      completion: structuredClone(review.completion),
    }),
  };
  if (contract.replyMode) delete contract.completion;
  memory.taskContract = contract;
  return contract;
}
module.exports = { reconcileTurn, bindContract };
