const { DesktopFormatError } = require("./chat-stream");
const tool = {
  name: "await_user_action",
  strict: true,
  description:
    "Hand an external prerequisite (QR scan, phone confirmation, authentication) to the owner. Show/speak message once, keep eyes active and resume automatically when the expected visible app state appears. Not for ordinary loading, uncertain clicks, sending approval, passwords, or recipient choices (use ask_user). Does not operate the computer.",
  parameters: {
    type: "object",
    properties: {
      message: { type: "string" },
      expected: { type: "string" },
      app: { type: "string" },
    },
    required: ["message", "expected", "app"],
    additionalProperties: false,
  },
};
function intent(v) {
  if (
    !v ||
    Object.keys(v).some((k) => !["message", "expected", "app"].includes(k)) ||
    !["message", "expected", "app"].every(
      (k) =>
        typeof v[k] === "string" &&
        v[k].trim() &&
        v[k].length <= (k === "app" ? 120 : 400),
    )
  )
    throw new DesktopFormatError("Invalid user prerequisite.");
  return { ...v };
}
module.exports = { tool, intent };
