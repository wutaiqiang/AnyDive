// Diagnostic lineage for the context ACTUALLY included in a request. Long
// checkpoint text may be clipped in payload logs; preserve bounded references
// separately, never another copy of conversations, screenshots or credentials.
const handbook = require("./handbook/catalog").entries;
const hotkeys = require("./handbook/hotkeys").entries;
const tipIds = new Map(
  handbook.flatMap((entry) => entry.tips.map((tip) => [tip, entry.id])),
);
const handbookIds = new Set([
  ...handbook.map((entry) => entry.id),
  "wechat-answered-choice",
]);
const hotkeyIds = new Set(hotkeys.map((entry) => entry.id));
const outcomes = new Set(["pending", "opened", "still-list", "uncertain"]);
const list = (value) => (Array.isArray(value) ? value : []);
const number = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value <= 1e14;
const timestamp = (value) =>
  Number.isFinite(value) && value >= 0 && value <= 1e14;

function cleanSummaries(value) {
  return list(value)
    .slice(0, 4)
    .filter((row) => row && number(row.messageIndex))
    .map((row) => {
      const out = { messageIndex: row.messageIndex };
      for (const key of [
        "partIndex",
        "goalId",
        "goalRevision",
        "historyCount",
        "previousTurnCount",
        "contextBytes",
        "instructionBytes",
        "toolBytes",
        "conversationBytes",
        "historyBytes",
        "observationBytes",
        "handbookBytes",
        "drawingBytes",
      ])
        if (number(row[key])) out[key] = row[key];
      for (const [key, allowed] of [
        ["handbook", handbookIds],
        ["hotkeys", hotkeyIds],
      ]) {
        const selected = row[key];
        if (number(selected?.count))
          out[key] = {
            count: Math.min(999, selected.count),
            entries: [
              ...new Set(
                list(selected.entries)
                  .slice(0, 32)
                  .filter((id) => allowed.has(id)),
              ),
            ].slice(0, 8),
          };
      }
      out.observations = list(row.observations)
        .slice(0, 8)
        .filter((r) => r && ["screen", "camera"].includes(r.source))
        .slice(0, 2)
        .map((r) => ({
          source: r.source,
          ...Object.fromEntries(
            ["frame", "capturedAt", "analyzedAt"]
              .filter((key) => (key === "frame" ? number : timestamp)(r[key]))
              .map((key) => [key, r[key]]),
          ),
          contextMatched: r.contextMatched === true,
          ...(typeof r.imageMatched === "boolean" && {
            imageMatched: r.imageMatched,
          }),
        }));
      out.visualEvidence = list(row.visualEvidence)
        .slice(0, 8)
        .filter((r) => r && ["screen", "camera"].includes(r.source))
        .slice(0, 2)
        .map((r) => ({
          source: r.source,
          ...Object.fromEntries(
            ["attached", "imageMatched", "contextMatched"]
              .filter((key) => typeof r[key] === "boolean")
              .map((key) => [key, r[key]]),
          ),
          ...Object.fromEntries(
            ["imageIndex", "captureSequence", "observationFrame"]
              .filter((key) => number(r[key]))
              .map((key) => [key, r[key]]),
          ),
          ...Object.fromEntries(
            ["capturedAt", "observationCapturedAt"]
              .filter((key) => timestamp(r[key]))
              .map((key) => [key, r[key]]),
          ),
          ...(typeof r.frameHash === "string" &&
            /^[a-f0-9]{24}$/u.test(r.frameHash) && {
              frameHash: r.frameHash,
            }),
          ...([
            "matched",
            "scene-only",
            "reference",
            "unavailable",
            "no-image",
          ].includes(r.background) && {
            background: r.background,
          }),
        }));
      if (outcomes.has(row.navigation?.outcome))
        out.navigation = {
          outcome: row.navigation.outcome,
          ...Object.fromEntries(
            ["dispatchedFrame", "observedFrame", "attempts"]
              .filter((key) => number(row.navigation[key]))
              .map((key) => [key, row.navigation[key]]),
          ),
        };
      const keyboard = row.keyboardNavigation;
      if (["control", "group", "app"].includes(keyboard?.kind))
        out.keyboardNavigation = {
          kind: keyboard.kind,
          ...Object.fromEntries(
            ["dispatchedFrame", "observedFrame", "attempts", "misses"]
              .filter((key) => number(keyboard[key]))
              .map((key) => [key, keyboard[key]]),
          ),
          ...(typeof keyboard.pending === "boolean" && {
            pending: keyboard.pending,
          }),
          ...([true, false, null].includes(keyboard.screenChanged) && {
            screenChanged: keyboard.screenChanged,
          }),
        };
      return out;
    });
}

function requestSummaries(body) {
  const result = [];
  const bytes = (value) =>
    value == null ? 0 : Buffer.byteLength(JSON.stringify(value));
  const instructionBytes =
    bytes(body.instructions) +
    [...list(body.messages), ...list(body.input)]
      .filter((message) => ["system", "developer"].includes(message?.role))
      .reduce((sum, message) => sum + bytes(message.content), 0);
  for (const messages of [body.messages, body.input]) {
    if (!Array.isArray(messages)) continue;
    // Bound parsing work too. Read current user checkpoints, not tool schemas
    // or megabytes of base64. This runs only for opted-in payload diagnostics.
    const start = Math.max(0, messages.length - 8);
    for (
      let messageIndex = start;
      messageIndex < messages.length;
      messageIndex++
    ) {
      const message = messages[messageIndex];
      if (message?.role !== "user") continue;
      const parts =
        typeof message.content === "string"
          ? [{ text: message.content }]
          : list(message.content).slice(0, 8);
      for (let partIndex = 0; partIndex < parts.length; partIndex++) {
        const text = parts[partIndex]?.text;
        if (
          typeof text !== "string" ||
          text.length > 256 * 1024 ||
          !text.startsWith("{")
        )
          continue;
        let context;
        try {
          context = JSON.parse(text);
        } catch {
          continue;
        }
        if (
          typeof context?.instruction !== "string" ||
          typeof context.request !== "string"
        )
          continue;
        const tips = list(context.handbook);
        const keys = list(context.hotkeys?.tips);
        result.push({
          messageIndex,
          ...(Array.isArray(message.content) && { partIndex }),
          goalId: context.goal?.id,
          goalRevision: context.goal?.revision,
          historyCount: list(context.history).length,
          previousTurnCount: list(context.conversation?.previousTurns).length,
          contextBytes: Buffer.byteLength(text),
          instructionBytes,
          toolBytes: bytes(body.tools),
          conversationBytes: bytes(context.conversation),
          historyBytes: bytes(context.history),
          observationBytes: bytes(context.observations),
          handbookBytes: bytes(context.handbook) + bytes(context.hotkeys),
          drawingBytes: bytes(context.screenDrawingState),
          handbook: {
            count: tips.length,
            entries: tips
              .slice(0, 8)
              .map(
                (tip) =>
                  tipIds.get(tip) ||
                  (typeof tip === "string" &&
                  tip.startsWith("WeChat answered choice:")
                    ? "wechat-answered-choice"
                    : null),
              ),
          },
          hotkeys: {
            count: keys.length,
            entries: keys
              .slice(0, 8)
              .map((tip) =>
                typeof tip === "string" ? tip.split(":", 1)[0] : null,
              ),
          },
          observations: context.observations,
          visualEvidence: context.visualEvidence,
          navigation: context.navigationFeedback,
          keyboardNavigation: context.keyboardNavigation,
        });
        if (result.length >= 4) return cleanSummaries(result);
      }
    }
  }
  return cleanSummaries(result);
}

module.exports = { requestSummaries, cleanSummaries };
