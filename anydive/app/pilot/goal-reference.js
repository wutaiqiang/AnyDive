// Provenance for memory only. Never an executable Goal token or permission.
function goalReference(value) {
  return value &&
    typeof value.scope === "string" &&
    value.scope.length <= 120 &&
    Number.isSafeInteger(value.goalId) &&
    value.goalId > 0 &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0
    ? { scope: value.scope, goalId: value.goalId, revision: value.revision }
    : undefined;
}

module.exports = { goalReference };
