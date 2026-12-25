// A display-only capability: no mouse, keyboard, files, scripts or app input.
// The fast local parser and the model tool both commit through ScreenInkWindow.
const { artKinds, positions } = require("./screen-ink");
const { isLetteringText, normalizeLetteringText } = require("./ink-art");
const { DesktopFormatError } = require("./chat-stream");
const instructions =
  "Exception to answer-only/no-tools policy: you have screen_ink for the owner's explicitly requested screen drawings, even in a camera/voice call without desktop assist. This draws a click-through local overlay, not mouse strokes in another app. Use it instead of claiming you cannot draw, opening a drawing app, writing a file, or returning ASCII art. It supports the listed templates and Chinese characters from the bundled offline stroke library plus A-Z/a-z/digits text up to 32 characters, preserving the exact requested characters, spelling and case. Write Chinese as Chinese; NEVER romanize unless pinyin is explicitly requested. For homophones or ambiguous names ask the owner to confirm the spelling rather than guess. Use screenDrawingState as the current local overlay truth, not old dialogue. When the owner asks to add/write lettering beside an existing tree, send ONLY letters; never replay the tree. Redraw or add another tree only when explicitly requested. A new tree plus text can be one batch; they animate sequentially. Empty or center placement keeps a large tree; do not pick a corner unless requested. Leave lettering position empty (or auto-tree) for non-overlapping layout: below the tree first, otherwise beside it. Only use above-tree/below-tree when the owner explicitly requests that position. Do not draw just because a camera, screen or prior conversation mentions drawing. Guests cannot use it. This overlay capability never grants desktop input; tools not provided for this turn remain forbidden. Do not claim finished before renderer confirmation.";
const tool = {
  name: "screen_ink",
  description:
    "Draw on the current display's click-through overlay, one stroke at a time; supports Christmas tree (dark red/green, Santa hat), other templates, and Chinese and English lettering (up to 32 characters; missing glyphs fail explicitly). A batch draws in order. Clear/undo/stop affect only this overlay, never applications. Do not use for clicking or typing into an app.",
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
              enum: [
                "",
                ...Object.keys(positions),
                "auto-tree",
                "above-tree",
                "below-tree",
              ],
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
    if (
      ![
        "",
        ...Object.keys(positions),
        "auto-tree",
        "above-tree",
        "below-tree",
      ].includes(position)
    )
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
        ? "auto-tree"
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
