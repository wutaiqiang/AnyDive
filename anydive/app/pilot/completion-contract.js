// The intent lane declares WHAT would finish this turn, never WHETHER it
// happened. Only fresh, source-bound executor/eye evidence can satisfy it.
// Keep the schema deliberately narrow; unsupported/compound tasks retain
// their normal planner + independent outcome-review loop.
function validCompletion(value) {
  if (!value || Array.isArray(value)) return false;
  if (value.kind === "media")
    return (
      Object.keys(value).every((key) => ["kind", "state"].includes(key)) &&
      ["paused", "playing"].includes(value.state)
    );
  return (
    Object.keys(value).every((key) =>
      ["kind", "direction", "amount"].includes(key),
    ) &&
    value.kind === "scroll" &&
    ["up", "down"].includes(value.direction) &&
    ["one", "all"].includes(value.amount)
  );
}

module.exports = { validCompletion };
