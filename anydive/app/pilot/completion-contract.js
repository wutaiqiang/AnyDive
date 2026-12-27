// The intent lane declares WHAT would finish this turn, never WHETHER it
// happened. Only fresh, source-bound executor/eye evidence can satisfy it.
// Keep the schema deliberately narrow; unsupported/compound tasks retain
// their normal planner + independent outcome-review loop.
function validCompletion(value) {
  return !!(
    value &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) =>
      ["kind", "direction", "amount"].includes(key),
    ) &&
    value.kind === "scroll" &&
    ["up", "down"].includes(value.direction) &&
    ["one", "all"].includes(value.amount)
  );
}

module.exports = { validCompletion };
