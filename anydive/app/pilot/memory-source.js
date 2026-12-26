// Historical attribution, never authentication or permission. Only the caller's
// admitted speaker is accepted; model summary/reference fields cannot replace it.
const { clean } = require("../control-history");
function speakerReference(value, key) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.id !== "string" ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(value.id) ||
    !["owner", "guest"].includes(value.role)
  )
    return undefined;
  return {
    id: value.id,
    role: value.role,
    name: clean(String(value.name || ""), key)
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .slice(0, 80),
  };
}
module.exports = { speakerReference };
