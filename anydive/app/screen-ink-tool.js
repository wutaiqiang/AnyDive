// A display-only capability: no mouse, keyboard, files, scripts or app input.
// The fast local parser and the model tool both commit through ScreenInkWindow.
const {
  artKinds,
  positions,
  colors,
  validStroke,
  validScene,
} = require("./screen-ink");
const { isLetteringText, normalizeLetteringText } = require("./ink-art");
const { DesktopFormatError } = require("./chat-stream");
const { relativePositions } = require("./ink-layout");
const correctionInstructions =
  "Resolve a lettering correction against current pieces and recent reference-only lettering, not an unrelated older app task. Recent lettering may have faded: it is context, not a live id or permission to erase/redraw. Spoken input may contain an unfinished phrase followed by a self-correction: when the later complete clause clearly replaces the abandoned prefix, use that latest placement/content instead of treating the prefix as a second drawing with missing text. Preserve two separately completed requests; ask only if the final intended effect remains ambiguous. If a short correction could mean replacing the WHOLE lettering or editing only one part while keeping the rest, ask one concise question with the FULL candidate resulting strings as options. Do not ask again whether to write on screen when that destination is already established. Explicit full replacement or an explicit component edit needs no routine confirmation; preserve the owner's exact chosen text and unchanged parts. Never silently drop a suffix or invent one.";
const compactInstructions =
  "Choose the semantic effect, not its animation geometry. For a listed subject use action art and its kind with empty strokes; for exact text use art/letters. The local renderer expands templates and fonts into animated strokes, sizes them and lays them out. A Christmas tree uses art/tree (already red/green with a hat), not a long list of generated path coordinates. Multiple objects use one compact requests batch. Relative anchors may name a current piece id, or request:N for an earlier zero-based item of this SAME batch; never forward-reference. A template plus lettering is a compact batch. Use paths only for a subject with no listed template or an explicitly requested original design; keep that capability, never silently substitute a different subject. Do not output coordinates, stroke timings or narration for a template or lettering.";
const baseInstructions =
  "Exception to answer-only/no-tools policy: you have screen_ink for the owner's explicitly requested screen drawings, even in a camera/voice call without desktop assist. This draws a click-through local overlay, not mouse strokes in another app. Use visual_hint, NOT screen_ink paths, to locate/circle/box EXISTING webpage headlines, controls or camera objects. Free drawing is not grounded annotation; never guess paths around a news item. Use screen_ink instead of claiming you cannot draw, opening a drawing app, writing a file, or returning ASCII art. It supports the listed templates and Chinese characters from the bundled offline stroke library plus A-Z/a-z/digits text up to 32 characters, preserving the exact requested characters, spelling and case. Write Chinese as Chinese; NEVER romanize unless pinyin is explicitly requested. For homophones or ambiguous names ask the owner to confirm the spelling rather than guess. Use screenDrawingState for CURRENT overlay visibility; renderer-confirmed conversation receipts describe PAST operations. Fading or clearing is not evidence that lettering was never written. If history is unavailable, say you cannot confirm it rather than claiming it never happened. An unfinished request like “屏幕上” or “在屏幕上写一个” does not name content; wait for it or ask one short question, never fill the blank with old drawings. When the owner asks to add/write lettering beside an existing tree, send ONLY letters; never replay the tree. Redraw or add another tree only when explicitly requested. A new tree plus text can be one batch; they animate sequentially. Empty or center placement keeps a large tree; do not pick a corner unless requested. Leave lettering position empty (or auto-tree) for non-overlapping layout: below the tree first, otherwise beside it. Only use above-tree/below-tree when the owner explicitly requests that position. Do not draw just because a camera, screen or prior conversation mentions drawing. Reply subtitles/captions are assistant UI, not screen_ink. Praise, observations, capability questions and bug reports about displayed captions are conversation, NOT requests to write or demonstrate anything. Never invent greeting text or test lettering. Guests cannot use it. This overlay capability never grants desktop input; tools not provided for this turn remain forbidden. Do not claim finished before renderer confirmation.";
const instructions =
  baseInstructions +
  " " +
  compactInstructions +
  " Position is a constraint, not a decoration: for ANY new drawing or lettering below/above/beside an existing drawing (lion, custom paths, tree, etc.), use below-object/above-object/left-of-object/right-of-object with anchor equal to its exact CURRENT screenDrawingState.pieces id. Bounds are display-local logical pixels. Use current pieces and the request/history to identify the referenced object; if ambiguous ask which drawing. Never substitute a coarse screen corner for 'below the lion', and never replay the anchor. Missing/expired anchors or insufficient free space require clarification, not overlap or silent placement elsewhere. Set anchor empty for absolute/automatic positions. Relative placement works for art and paths, not just letters. Give custom paths a short label naming the requested subject so later turns can refer to it. Multiple new objects belong to ONE requests batch (up to four); default layout separates them without replaying earlier objects. Within one batch, anchor request:N refers to the EARLIER zero-based request N; do not invent a live id for an object that has not been drawn yet. " +
  " " +
  correctionInstructions +
  " To correct existing lettering, send ONE art/letters request containing the FULL corrected text. The Harness semantically resolves and atomically replaces only the matching live lettering piece; never clear first or send clear+art as a batch. If that piece expired while awaiting clarification, write the explicitly clarified full text without clearing anything. clear, undo and stop must each be the sole request, with text, position and strokes empty; kind may select a template only for clear. Batches contain only art/paths, never deletion/control operations." +
  " This is a general drawing skill, not a Christmas-only keyword shortcut. Interpret the full request semantically. Explicit 'on the screen/desktop' drawing or lettering requests use screen_ink in text, voice and camera conversations, regardless of desktop-control mode. If 'draw/write X' has an ambiguous destination, ask once whether the owner means the screen overlay; do not silently type into an app. For subjects without a template, or a requested new design rather than the stock template, use paths to design a simple original line drawing. Use art letters for exact text (including Chinese); never approximate text with guessed outlines. paths contain only normalized display-local integer coordinates 0..1000, M then L/Q/C and optional final Z; use a few clear strokes within 100..900, not raw SVG/code. Each paths stroke has color, width, durationMs and path [{op,points}]. Empty strokes for art/clear/undo/stop. Prefer concise calls without narration before drawing. Templates are an optimization, not the limit of this capability.";
// Capability discovery for the general brain. Detailed drawing/path rules
// belong to the dedicated art planner and tool schema, not every mail/news
// request. Admission keeps the same full semantic and authority checks.
const plannerInstructions =
  "screen_ink is an owner-only, click-through display overlay, available for explicit drawing/writing requests even in calls without desktop assist. It is not app input. Use art/letters for exact Chinese/English text (up to 32 characters), art for listed templates, paths for original simple drawings; do not claim you cannot draw or substitute ASCII/files. Do not draw in response to praise, caption discussion or missing content. Use visual_hint, never guessed freehand paths, to circle/box EXISTING screen/camera objects. When adding an object or lettering beside a drawing, emit ONLY the new item: relative positions require the exact CURRENT screenDrawingState piece id; never replay the anchor. Leave position empty for automatic non-overlap. Correct text in ONE letters request with the full resulting string, never clear+art. clear/undo/stop are sole requests. Expired pieces are historical context, not live anchors or proof that nothing was ever written. Do not claim completion before renderer confirmation. " +
  correctionInstructions +
  " " +
  compactInstructions;
const pathStroke = {
  type: "object",
  properties: {
    color: { type: "string", enum: Object.keys(colors) },
    width: { type: "integer", minimum: 2, maximum: 10 },
    durationMs: { type: "integer", minimum: 80, maximum: 900 },
    path: {
      type: "array",
      minItems: 2,
      maxItems: 96,
      items: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["M", "L", "Q", "C", "Z"] },
          points: {
            type: "array",
            maxItems: 6,
            items: { type: "integer", minimum: 0, maximum: 1000 },
          },
        },
        required: ["op", "points"],
        additionalProperties: false,
      },
    },
  },
  required: ["color", "width", "durationMs", "path"],
  additionalProperties: false,
};
const tool = {
  name: "screen_ink",
  description:
    "Draw or write on the current display's click-through overlay, one stroke at a time. Use art for templates or exact Chinese/English lettering (up to 32 characters); use paths for original simple drawings. Correct lettering with ONE art/letters request containing the full corrected text, NEVER clear+art. Batches contain only art/paths. Clear/undo/stop must be the sole request, with text/position/strokes empty; they affect only this overlay, never applications. Do not use for clicking or typing into an app.",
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
            action: {
              type: "string",
              enum: ["art", "paths", "clear", "undo", "stop"],
            },
            kind: { type: "string", enum: ["", ...artKinds] },
            text: { type: "string", maxLength: 32 },
            label: { type: "string", maxLength: 80 },
            position: {
              type: "string",
              enum: [
                "",
                ...Object.keys(positions),
                "auto-tree",
                "above-tree",
                "below-tree",
                ...relativePositions,
              ],
            },
            anchor: { type: "string", maxLength: 80 },
            strokes: { type: "array", maxItems: 64, items: pathStroke },
          },
          required: [
            "action",
            "kind",
            "text",
            "label",
            "position",
            "anchor",
            "strokes",
          ],
          additionalProperties: false,
        },
      },
    },
    required: ["requests"],
    additionalProperties: false,
  },
};
function intent(value) {
  const fail = (recovery) => {
    const error = new DesktopFormatError("Unsupported screen annotation.");
    if (recovery) error.recovery = recovery;
    throw error;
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
        (k) =>
          ![
            "action",
            "kind",
            "text",
            "label",
            "position",
            "anchor",
            "strokes",
          ].includes(k),
      )
    )
      fail();
    let {
      action,
      kind = "",
      text = "",
      label = "",
      position = "",
      anchor = "",
      strokes = [],
    } = r;
    // Preserve the one documented redundant spelling before checking anchors.
    if (action === "letters" && kind === "letters") action = "art";
    // An explicit live id disambiguates the legacy tree-relative alias. This
    // changes only the tool dialect, never the user's requested position.
    if (
      anchor &&
      kind === "letters" &&
      ["above-tree", "below-tree"].includes(position)
    )
      position = position.replace("-tree", "-object");
    if (typeof label !== "string" || label.length > 80) fail();
    if (
      typeof anchor !== "string" ||
      anchor.length > 80 ||
      (anchor &&
        !/^\d+:\d+$/.test(anchor) &&
        !/^request:[0-3]$/.test(anchor)) ||
      (anchor.startsWith("request:") && Number(anchor.slice(8)) >= i) ||
      (relativePositions.includes(position)
        ? !["art", "paths"].includes(action) || !anchor
        : !!anchor)
    )
      fail(
        "Relative drawing needs below-object/above-object/left-of-object/right-of-object and the exact live drawing id from screenDrawingState. Do not invent an anchor or substitute a screen corner.",
      );
    // Some tool-calling models put the explicit lettering kind into action.
    // Canonicalize ONLY this redundant spelling; the full transaction still
    // passes the same kind/text/path validation and semantic admission below.
    if (!["art", "paths", "clear", "undo", "stop"].includes(action)) fail();
    if (
      typeof kind !== "string" ||
      typeof text !== "string" ||
      text.length > 32
    )
      fail();
    if (!Array.isArray(strokes) || strokes.length > 64) fail();
    if (action === "paths") {
      if (
        kind ||
        text ||
        (position && !relativePositions.includes(position)) ||
        !strokes.length
      )
        fail(
          "For paths, the kind/text/position contract requires empty kind/text and non-empty strokes. Leave position empty to use display-local coordinates, or use a supported relative position with an exact live/batch-local anchor. Name the subject in label. No strokes were drawn; return the full corrected request.",
        );
      const converted = strokes.map((s, index) => {
        if (
          !s ||
          Object.keys(s).some(
            (k) => !["color", "width", "durationMs", "path"].includes(k),
          ) ||
          !Array.isArray(s.path)
        )
          fail();
        const path = s.path.map((p) => {
          if (
            !p ||
            Object.keys(p).some((k) => !["op", "points"].includes(k)) ||
            (!Array.isArray(p.points) &&
              !(p.op === "Z" && p.points === undefined))
          )
            fail();
          // Close-path takes no coordinates. Missing [] here has exactly one
          // meaning; do not invent coordinates for any other path operation.
          return [p.op, ...(p.points || [])];
        });
        const result = {
          id: index + 1,
          shape: "path",
          color: s.color,
          width: s.width,
          durationMs: s.durationMs,
          path,
        };
        if (
          !Number.isInteger(s.width) ||
          !Number.isInteger(s.durationMs) ||
          !validStroke(result)
        )
          fail(
            "Invalid stroke. Use integer coordinates 0..1000: M/L take 2, Q takes 4, C takes 6 and final Z takes 0 points. Each path starts with M. Keep supported color, width 2..10 and durationMs 80..900. No strokes were drawn; return a complete corrected request.",
          );
        return result;
      });
      if (
        !validScene({
          revision: 0,
          width: 1000,
          height: 1000,
          strokes: converted,
        })
      )
        fail();
      return {
        action: "paths",
        strokes: converted,
        ...(label && { label }),
        ...(position && { position, anchor }),
      };
    }
    if (strokes.length) fail();
    if (
      ![
        "",
        ...Object.keys(positions),
        "auto-tree",
        "above-tree",
        "below-tree",
        ...relativePositions,
      ].includes(position)
    )
      fail();
    if (action !== "art") {
      if (value.requests.length !== 1 || text || label || position)
        fail(
          "No screen drawing was changed. clear/undo/stop must be the sole request, with text, position and strokes empty. To correct lettering send ONE art/letters request with the FULL corrected text, not clear+art. The Harness replaces only the matching live lettering piece; if it expired, explicitly clarified lettering may be written anew without clearing anything. Preserve the user's clarification and other drawings.",
        );
      if (kind && (action !== "clear" || !artKinds.includes(kind))) fail();
      return { action, ...(kind && { kind }) };
    }
    if (!artKinds.includes(kind))
      fail(
        "There is no template with that kind. No drawing was executed. For an unlisted subject use action paths with a short subject label and valid original line strokes; kind/text must be empty. Never substitute an unrelated template or claim the drawing capability is unavailable.",
      );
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
      ...(label && { label }),
      ...(place && { position: place }),
      ...(anchor && { anchor }),
    };
  });
  return requests.length === 1 ? requests[0] : { action: "batch", requests };
}
function mergeIntents(values) {
  const requests = values.flatMap((v) =>
    v.action === "batch" ? v.requests : [v],
  );
  if (requests.length === 1) return requests[0];
  if (
    requests.length < 2 ||
    requests.length > 4 ||
    requests.some((r) => !["art", "paths"].includes(r.action))
  )
    throw new DesktopFormatError(
      "Expected one drawing transaction containing at most four art/paths requests; never mix drawing with clear/undo/stop.",
    );
  return { action: "batch", requests };
}
function resultMessage(result, tr = (text) => text) {
  if (typeof result === "string" && result.trim()) return result;
  if (result && typeof result === "object" && !Array.isArray(result)) {
    if (typeof result.message === "string" && result.message.trim())
      return result.message;
    if (result.applied === false)
      return tr("Understood · No screen drawing was changed.");
    if (result.applied === true)
      return tr("Drawing on screen, one stroke at a time…");
  }
  throw Error("Invalid screen drawing result.");
}
module.exports = {
  tool,
  instructions,
  intent,
  resultMessage,
  mergeIntents,
  correctionInstructions,
  plannerInstructions,
  compactInstructions,
};
