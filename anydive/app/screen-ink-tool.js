// A display-only capability: no mouse, keyboard, files, scripts or app input.
// The fast local parser and the model tool both commit through ScreenInkWindow.
const { artKinds, positions } = require("./screen-ink");
const { isLetteringText, normalizeLetteringText } = require("./ink-art");
const { DesktopFormatError } = require("./chat-stream");
const instructions =
  "Exception to answer-only/no-tools policy: you have screen_ink for the owner's explicitly requested screen drawings, even in a camera/voice call without desktop assist. This draws a click-through local overlay, not mouse strokes in another app. Use it instead of claiming you cannot draw, opening a drawing app, writing a file, or returning ASCII art. It supports the listed templates and arbitrary A-Z/a-z/digits text up to 32 characters, preserving spelling and case. For a tree plus text, send both requests in one call; they animate sequentially. Use above-tree for its lettering. Do not draw just because a camera, screen or prior conversation mentions drawing. Guests cannot use it. This overlay capability never grants desktop input; tools not provided for this turn remain forbidden. Do not claim finished before renderer confirmation.";
const tool = {
  name: "screen_ink",
  description:
    "Draw on the current display's click-through overlay, one stroke at a time; supports Christmas tree (dark red/green, Santa hat), other templates, and arbitrary English letters/words. A batch draws in order. Clear/undo/stop affect only this overlay, never applications. Do not use for clicking or typing into an app.",
  strict: true,
  parameters: {
    type: "object",
    properties: {
      requests: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        items: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["art", "clear", "undo", "stop"] },
            kind: { type: "string", enum: ["", ...artKinds] },
            text: { type: "string", maxLength: 32 },
            position: {
              type: "string",
              enum: ["", ...Object.keys(positions), "above-tree"],
            },
          },
          required: ["action", "kind", "text", "position"],
          additionalProperties: false,
        },
      },
    },
    required: ["requests"],
    additionalProperties: false,
  },
};
function intent(value) {
  const fail = () => {
    throw new DesktopFormatError("Unsupported screen annotation.");
  };
  if (
    !value ||
    Object.keys(value).some((k) => k !== "requests") ||
    !Array.isArray(value.requests) ||
    value.requests.length < 1 ||
    value.requests.length > 4
  )
    fail();
  const requests = value.requests.map((r, i) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) fail();
    if (
      Object.keys(r).some(
        (k) => !["action", "kind", "text", "position"].includes(k),
      )
    )
      fail();
    const { action, kind = "", text = "", position = "" } = r;
    if (!["art", "clear", "undo", "stop"].includes(action)) fail();
    if (
      typeof kind !== "string" ||
      typeof text !== "string" ||
      text.length > 32
    )
      fail();
    if (!["", ...Object.keys(positions), "above-tree"].includes(position))
      fail();
    if (action !== "art") {
      if (value.requests.length !== 1 || text || position) fail();
      if (kind && (action !== "clear" || !artKinds.includes(kind))) fail();
      return { action, ...(kind && { kind }) };
    }
    if (!artKinds.includes(kind)) fail();
    if (
      kind === "letters"
        ? !isLetteringText(normalizeLetteringText(text))
        : text !== ""
    )
      fail();
    const place =
      position ||
      (kind === "letters" &&
      value.requests.slice(0, i).some((r) => r.kind === "tree")
        ? "above-tree"
        : "");
    return {
      action,
      kind,
      ...(kind === "letters" && { text: normalizeLetteringText(text) }),
      ...(place && { position: place }),
    };
  });
  return requests.length === 1 ? requests[0] : { action: "batch", requests };
}
module.exports = { tool, instructions, intent };
