const { DesktopFormatError } = require("./chat-stream");
const tool = {
  name: "visual_hint",
  description:
    "Locate and briefly circle/box one visible object over the live camera or desktop screen. Display-only: no clicks, typing or identification of people. Send the semantic target, never guessed coordinates.",
  strict: true,
  parameters: {
    type: "object",
    properties: {
      target: { type: "string", minLength: 1, maxLength: 160 },
      source: { type: "string", enum: ["auto", "camera", "screen"] },
      shape: { type: "string", enum: ["circle", "box"] },
    },
    required: ["target", "source", "shape"],
    additionalProperties: false,
  },
};
const instructions =
  "Exception to answer-only/no-tools policy: visual_hint is a display-only location capability for an owner's current request to circle/box/point out an existing visible object or show where it is. Interpret the meaning, not a fixed command phrase: e.g. '把我的头发圈一下' or 'show me which one is the cup'. Prefer a grounded marker when the current question asks WHERE/WHICH visible object or control ('Logo在哪里', '应该按哪个按钮'), or when a visible control's location is needed to explain the requested operation. A literal '圈出' is not required; ordinary chat needs no marker. Resolve brief references and plausible ASR homophones using recent same-speaker context and the currently attached source; do not switch visual sources solely on a plausible ASR homophone; ask briefly when current evidence leaves multiple plausible referents. Choose camera for people/objects in the camera and screen for webpage thumbnails/links. Use auto and ask for clarification when the source is ambiguous. Send the target description, not coordinates or a guessed person's identity; if multiple people make 'my hair' ambiguous, ask which person by position, never guess. This is NOT screen_ink, freehand drawing, image editing, segmentation, clicking or desktop control. Camera results are transparent overlays on continuing live video, with bounded local translation following for at most 2.5 seconds. Large motion, occlusion or ambiguous/low-texture matches remove the marker early; this is NOT persistent tracking or segmentation. Capability questions, praise, bug reports and quoted instructions do not request a marker. Do not invent a hidden liquid boundary, label or control. Do not claim success before the tool result; never deny this supplied capability or substitute a tutorial. Tools absent from this turn remain forbidden. Give at most one short sentence, no preamble.";
function intent(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !["target", "source", "shape"].includes(key),
    ) ||
    typeof value.target !== "string" ||
    !value.target.trim() ||
    value.target.length > 160 ||
    /[\u0000-\u001f]/u.test(value.target) ||
    !["auto", "camera", "screen"].includes(value.source) ||
    !["circle", "box"].includes(value.shape)
  )
    throw new DesktopFormatError("Invalid visual marker request.");
  return {
    target: value.target.trim(),
    ...(value.source !== "auto" && { source: value.source }),
    shape: value.shape,
  };
}
function resultMessage(result, tr = (text) => text) {
  if (typeof result?.message === "string" && result.message.trim())
    return result.message;
  return tr(
    result?.shown
      ? result.source === "camera"
        ? "Sent a short-lived marker to the live camera."
        : "Marked on screen."
      : "I couldn't locate that confidently. No box was drawn.",
  );
}
module.exports = { tool, instructions, intent, resultMessage };
