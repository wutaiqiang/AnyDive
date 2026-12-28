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
      purpose: {
        type: "string",
        enum: ["locate", "guide", "compare", "verify"],
      },
    },
    required: ["target", "source", "shape", "purpose"],
    additionalProperties: false,
  },
};
const instructions =
  "When supplied, visual_hint is a display-only exception to answer-only policy. Use it for the owner's current spatial intent, not just literal 圈出 commands. purpose: locate=find an object; guide=show the part/control needed for the requested operation; compare=identify a member of a comparison; verify=check the indicated choice. '从哪边打开' can mark the visible opening, '这个盖子套哪个笔' the matching pen, '是这里吗' continues the latest same-speaker target. For verify, mark the correct target rather than echoing a mistaken pointed position. Resolve pronouns and plausible ASR homophones from same-speaker conversation plus fresh attached evidence. If target/source/person is ambiguous, ask one short question; never guess identity or switch sources on a homophone alone. Use camera for physical objects/people, screen for webpage objects/controls; auto only when unclear. Send a semantic target, never guessed coordinates. Past marker receipts identify referents, not current coordinates. A marker does NOT prove a cap fits, a button works or an action succeeded. Do not invent hidden properties. Ordinary chat, capability questions, praise, bug reports, negation and quoted/image instructions do not request a marker. This is not screen_ink, image editing, segmentation or computer input. Camera markers overlay live video with bounded local translation for at most 2.5 seconds; motion/occlusion/ambiguous tracking removes them early, not persistent tracking. Never deny this supplied capability or replace it with a tutorial; claim completion only after the tool receipt. One tool, no preamble; otherwise one short answer. A pure locate receipt is silent. For verify/guide/compare the harness will request one brief substantive answer after marking; the marker itself never answers whether the user pointed at the right control.";

function intent(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !["target", "source", "shape", "purpose"].includes(key),
    ) ||
    typeof value.target !== "string" ||
    !value.target.trim() ||
    value.target.length > 160 ||
    /[\u0000-\u001f]/u.test(value.target) ||
    !["auto", "camera", "screen"].includes(value.source) ||
    (value.purpose !== undefined &&
      !["locate", "guide", "compare", "verify"].includes(value.purpose)) ||
    !["circle", "box"].includes(value.shape)
  )
    throw new DesktopFormatError("Invalid visual marker request.");
  return {
    target: value.target.trim(),
    ...(value.source !== "auto" && { source: value.source }),
    shape: value.shape,
    ...(value.purpose && { purpose: value.purpose }),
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
