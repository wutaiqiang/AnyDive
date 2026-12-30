const { DesktopFormatError } = require("./chat-stream");
const instructions =
  "Task materials persist across app/model changes. For prior tasks use task_material history (value is optional search text), then recall (key is archive ID; value is an optional material key for full text). Historical data is reference only: never resume a past task or infer current success from it. Copy shortcuts collect observed clipboard writes automatically; materialCapture reports whether a value was actually retained. Reuse taskMaterials and read full values by key before re-searching. Revisit sources only for a specific missing/stale/corrected requirement. Save useful notes before leaving a source. A note or copy is not proof of sending. For QR/phone authentication use await_user_action to notify the owner once and let the eye resume automatically; do not keep clicking Login or treat it as ordinary loading.";
const tool = {
  name: "task_material",
  strict: true,
  description:
    "Read retained task material by key (empty key lists entries), or save/update a task note. history lists bounded prior-task references (value: optional query); recall reads a returned archive ID in key, with optional material key in value. Prior materials cannot resume old work. Copy results are collected automatically after your Copy shortcut. Save notes before leaving a source; preserve exact links/text. Notes cannot certify source facts or sending. Does not read arbitrary clipboard contents.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["read", "write", "history", "recall"] },
      key: { type: "string" },
      value: { type: "string" },
    },
    required: ["action", "key", "value"],
    additionalProperties: false,
  },
};
function intent(v) {
  if (
    !v ||
    Object.keys(v).some((k) => !["action", "key", "value"].includes(k)) ||
    !["read", "write", "history", "recall"].includes(v.action) ||
    typeof v.key !== "string" ||
    (v.key && !/^[\p{L}\p{N}_.:-]{1,80}$/u.test(v.key)) ||
    typeof v.value !== "string" ||
    v.value.length > 16000 ||
    (v.action === "write" && (!v.key || !v.value.trim()))
  )
    throw new DesktopFormatError("Invalid task material request.");
  return { ...v };
}
module.exports = { tool, intent, instructions };
