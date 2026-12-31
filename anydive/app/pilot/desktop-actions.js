// Function-call protocol. Both this shape and legacy command strings compile
// to the existing DSL/executor; this adapter never dispatches desktop input.
const { DesktopFormatError } = require("../chat-stream");
const integer = (minimum, maximum) => ({ type: "integer", minimum, maximum });
const string = (maxLength = 5000) => ({
  type: "string",
  minLength: 1,
  maxLength,
});
const point = { x: integer(0, 1000), y: integer(0, 1000) };
const deletion = { type: ["string", "null"], maxLength: 5000 };
const shape = (names, fields = {}) => ({
  type: "object",
  properties: { action: { type: "string", enum: names }, ...fields },
  required: ["action", ...Object.keys(fields)],
  additionalProperties: false,
});
const variants = [
  shape(["open", "switch"], { app: string(80) }),
  shape(["focus"], { app: { type: "string", maxLength: 80 } }),
  shape(["type", "paste", "done"], { text: string() }),
  shape(["activate"], { text: string(180), deletion }),
  shape(["focus_next", "focus_previous"], { text: string(180) }),
  shape(["press", "hotkey"], { key: string(80), deletion }),
  shape(["keydown", "keyup"], { key: string(16) }),
  shape(["click", "double", "right"], { ...point, deletion }),
  shape(["focusclick", "move"], point),
  shape(["drag"], { ...point, deletion }),
  shape(["scroll"], { dy: integer(-3000, 3000), dx: integer(-3000, 3000) }),
  shape(["open_url"], { url: string(2048) }),
  shape(["observe", "sleep", "wait"], { ms: integer(0, 5000) }),
  shape(["wait_until"], { ms: integer(0, Number.MAX_SAFE_INTEGER) }),
  shape(["display"], { index: integer(1, 64) }),
  shape(["media_seek"], {
    seconds: { type: "number", minimum: 0, maximum: 2592000 },
  }),
  shape(["media_volume"], {
    value: { type: "number", minimum: 0, maximum: 1 },
  }),
  shape([
    "inspect",
    "release",
    "clear",
    "down",
    "up",
    "media_pause",
    "media_play",
  ]),
  shape(["inspect", "box", "circle", "highlight", "line", "arrow"], {
    ...point,
    w: integer(0, 1000),
    h: integer(0, 1000),
  }),
  shape(["label"], { ...point, text: string() }),
];
const instructions =
  "desktop takes an actions array, not a commands string. Each item is a real action with typed parameters. expect and target are separate optional planning metadata, never actions or proof. Always include at least one action; use done alone for a verified final result. For done, expect/target are ignored and never establish completion. Use raw text values: the JSON serializer handles quotes and newlines. Do not output DSL lines, @@ separators, code or selectors. For one open/switch/focus use empty expect and target so native foreground verification can run; do not add observe just to get the normal fresh frame. Known safe input can be batched up to the next unknown state. A deletion description belongs only to its immediate action; null means no explicit deletion marker, not permission to bypass existing checks.";
const tool = {
  name: "desktop",
  strict: true,
  description:
    instructions +
    " " +
    require("./keyboard-navigation").inputPolicy +
    " " +
    require("./browser-navigation-policy") +
    " " +
    require("./focused-input").policy +
    " wait/sleep use ms as a relative duration (0..5000). wait_until uses ms as an absolute process-monotonic deadline no more than 5 seconds ahead; never use it for a relative delay." +
    " paste uses literal clipboard text, not Enter key events. Inspect a complete multiline draft before a separate explicit send. Never guess newline/send bindings from another app or user's settings." +
    " Coordinates are full-display integers 0..1000. app names must be known; activate uses ROLE:EXACT LABEL from fresh controls. focus_next/focus_previous use the same text (also textfield) for bounded local Tab navigation with native focus checks, not per-key model calls. Chain known fields in the same window, rebinding each stage; input/select-all requires bound focus. Requested Enter/Space ends the chain; inspect before further input. press/hotkey use key (e.g. cmd+f). type/paste use text. scroll uses signed dy/dx (negative up, positive down). inspect without a crop gets a fresh full frame. Return at most 16 actions; stop at an observation boundary. Media operations require an advertised interface. All actions retain normal grounding, effect receipts, approval and verification.",
  parameters: {
    type: "object",
    properties: {
      actions: {
        type: "array",
        minItems: 1,
        maxItems: 16,
        items: { anyOf: variants },
      },
      expect: { type: "string", maxLength: 320 },
      target: { type: "string", maxLength: 240 },
    },
    required: ["actions", "expect", "target"],
    additionalProperties: false,
  },
};
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (message, details = {}) => {
  throw Object.assign(new DesktopFormatError(message), details);
};
function matches(value, spec) {
  const types = Array.isArray(spec.type) ? spec.type : [spec.type];
  if (value === null) return types.includes("null");
  if (types.includes("string") && typeof value === "string")
    return (
      (!spec.enum || spec.enum.includes(value)) &&
      value.length >= (spec.minLength || 0) &&
      value.length <= (spec.maxLength ?? Infinity) &&
      !value.includes("\0")
    );
  if (
    (types.includes("integer") || types.includes("number")) &&
    typeof value === "number"
  )
    return (
      Number.isFinite(value) &&
      (!types.includes("integer") || Number.isSafeInteger(value)) &&
      value >= spec.minimum &&
      value <= spec.maximum
    );
  return false;
}
function validAction(row, spec) {
  return (
    object(row) &&
    Object.keys(row).every((k) => Object.hasOwn(spec.properties, k)) &&
    spec.required.every(
      (k) =>
        (k === "deletion" && row[k] === undefined) || Object.hasOwn(row, k),
    ) &&
    Object.entries(row).every(([k, v]) => matches(v, spec.properties[k]))
  );
}
function serialize(row) {
  const a = row.action;
  if (Object.hasOwn(row, "app"))
    return a + (row.app ? " " + JSON.stringify(row.app) : "");
  if (a === "label")
    return `${a} ${row.x},${row.y} ${JSON.stringify(row.text)}`;
  if (Object.hasOwn(row, "text")) return a + " " + JSON.stringify(row.text);
  if (Object.hasOwn(row, "key")) {
    if (/[\r\n\0]/u.test(row.key))
      fail("A key must be one chord, not command text.");
    return a + " " + row.key;
  }
  if (Object.hasOwn(row, "url")) return a + " " + JSON.stringify(row.url);
  if (Object.hasOwn(row, "dy")) return `${a} ${row.dy},${row.dx}`;
  if (Object.hasOwn(row, "x"))
    return (
      a +
      " " +
      [row.x, row.y, ...(Object.hasOwn(row, "w") ? [row.w, row.h] : [])].join(
        ",",
      )
    );
  for (const field of ["ms", "index", "seconds", "value"])
    if (Object.hasOwn(row, field)) return a + " " + row[field];
  return a;
}
function metadata(args, key, max) {
  const value = args[key] ?? "";
  if (
    typeof value !== "string" ||
    value.length > max ||
    /[\r\n\0]/u.test(value)
  )
    fail("Invalid desktop " + key + ".");
  return value;
}
function legacy(args) {
  if (Object.hasOwn(args, "actions"))
    fail("Use either legacy commands or typed actions, never both.");
  if (
    Object.keys(args).some((k) => !["commands", "expect", "target"].includes(k))
  )
    fail("Unsupported desktop argument. Follow the supplied desktop schema.");
  if (
    typeof args.commands !== "string" ||
    !args.commands.trim() ||
    args.commands.length > 16000
  )
    fail(
      "desktop commands must be a non-empty string of at most 16000 characters.",
    );
  const values = {
    expect: metadata(args, "expect", 320),
    target: metadata(args, "target", 240),
  };
  if (!values.expect.trim() && !values.target.trim()) return args.commands;
  // Compatibility for misplaced planning fields, NOT a second action list.
  // Use the DSL's string-aware normalizer so text containing newlines or @@
  // stays data. Conflicting metadata must be repaired, never silently chosen.
  const rows = require("./dsl")
    .normalizeCommands(args.commands)
    .trim()
    .split(/\r?\n/);
  const seen = new Set();
  while (/^(expect|target)\s/u.test(rows[0]?.trim())) {
    const [, key, text] = /^(expect|target)\s+([\s\S]*)$/u.exec(
      rows.shift().trim(),
    );
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      fail("Invalid desktop " + key + ".");
    }
    value = metadata({ [key]: value }, key, key === "expect" ? 320 : 240);
    if (
      !value.trim() ||
      seen.has(key) ||
      (values[key].trim() && values[key] !== value)
    )
      fail("Conflicting desktop " + key + ".");
    seen.add(key);
    values[key] = value;
  }
  // As with typed done, commentary is not evidence of completion; the normal
  // terminal reviewer still runs. No input/deletion line is ever discarded.
  if (rows.length === 1 && /^done\s/u.test(rows[0])) return rows[0];
  const text = [
    ...Object.entries(values)
      .filter(([, v]) => v.trim())
      .map(([k, v]) => k + " " + JSON.stringify(v)),
    ...rows,
  ].join("\n");
  if (text.length > 16000) fail("Desktop command batch too large.");
  return text;
}
function compile(args) {
  if (!object(args)) fail("desktop arguments must be an object.");
  if (Object.hasOwn(args, "commands")) return legacy(args);
  if (
    Object.keys(args).some(
      (k) => !["actions", "expect", "target"].includes(k),
    ) ||
    !Array.isArray(args.actions) ||
    !args.actions.length ||
    args.actions.length > 16
  )
    fail(
      "desktop needs a non-empty actions array. expect/target alone do not execute anything.",
      Object.keys(args).every((k) =>
        ["actions", "expect", "target"].includes(k),
      ) &&
        (args.actions === undefined ||
          (Array.isArray(args.actions) && !args.actions.length))
        ? { code: "missing-action" }
        : {},
    );
  const lines = [];
  const terminal =
    args.actions.length === 1 && args.actions[0]?.action === "done";
  for (const [key, max] of [
    ["expect", 320],
    ["target", 240],
  ]) {
    const value = metadata(args, key, max);
    // Terminal metadata is model commentary, not an executable expectation
    // or proof. The existing terminal reviewer still decides completion.
    if (value.trim() && !terminal)
      lines.push(key + " " + JSON.stringify(value));
  }
  if (
    args.actions.some((row) => row?.action === "done") &&
    args.actions.length !== 1
  )
    fail("done must be the only action.");
  for (const row of args.actions) {
    if (!variants.some((spec) => validAction(row, spec))) {
      const spec = variants.find((s) =>
        s.properties.action.enum.includes(row?.action),
      );
      // Preserve the same semantic error in both protocols. An invalid
      // envelope/unknown action is NOT an executable partial proposal.
      if (object(row) && spec) {
        for (const field of ["x", "y", "w", "h"]) {
          if (
            spec.properties[field] &&
            Object.hasOwn(row, field) &&
            !matches(row[field], spec.properties[field])
          ) {
            const details = require("./protocol-feedback").coordinateFailure(
              row.action,
              field,
              row[field],
            );
            fail("Invalid typed desktop coordinate.", details);
          }
        }
      }
      fail("Invalid typed desktop action or parameters.");
    }
    if (row.deletion != null) {
      if (!row.deletion.trim())
        fail("A deletion marker needs an explicit description.");
      lines.push("delete " + JSON.stringify(row.deletion));
    }
    lines.push(serialize(row));
  }
  const text = lines.join("\n");
  if (text.length > 16000) fail("Desktop command batch too large.");
  // Validate every generated line, including held input, boundaries and
  // deletion semantics, before returning anything to the execution loop.
  try {
    require("./dsl").planBatch(text);
  } catch (error) {
    fail(error.message, {
      ...(error.code && { code: error.code }),
      ...(error.action && { action: error.action }),
      ...(error.coordinate && { coordinate: error.coordinate }),
      hint: error.hint,
      line: error.line,
      command: error.command,
    });
  }
  return text;
}
function enabled(base = {}) {
  return (
    (base.desktopProtocol ?? process.env.ANYDIVE_DESKTOP_PROTOCOL) === "typed"
  );
}
function repairInstructions(protocol = "legacy") {
  if (protocol === "typed")
    return "Reissue desktop using its actions array with raw typed parameters. Include at least one actual action; keep expect/target separate as planning metadata. JSON handles text quotes and newlines. Do not output DSL lines. Do not repeat completed actions.";
  const lines =
    'Quote every text argument, for example type "中国". Use exactly one command per line. Put expect/target as quoted lines before input, not as outer fields. Do not repeat completed actions.';
  if (protocol === "raw") return "Reissue the desktop command text. " + lines;
  return (
    'Reissue desktop with one commands string matching the supplied schema; escape quotes and newlines in JSON. Example: {"commands":"type \\"中国\\""}. ' +
    lines
  );
}
module.exports = { tool, compile, instructions, enabled, repairInstructions };
