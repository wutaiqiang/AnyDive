// Nonterminal, source-bound reply output. It has no desktop/settings authority.
const { DesktopFormatError } = require("./chat-stream");
const tool = {
  name: "read_passage",
  description:
    "Read ONE new passage from the CURRENT article/screen in an explicitly requested scroll-and-read task. Quote source text in reading order, never summarize, invent missing text or repeat delivered passages. Supply the current frame number. Usually 200-700 characters. This outputs text (and TTS if enabled), NOT task completion. After it, inspect/scroll moderately to obtain the next unread passage. Never change voice settings or use browser Speak shortcuts.",
  parameters: {
    type: "object",
    properties: {
      frame: { type: "integer", minimum: 1 },
      text: { type: "string", minLength: 1, maxLength: 1500 },
    },
    required: ["frame", "text"],
    additionalProperties: false,
  },
};
const instructions =
  "If the latest admitted request requires BOTH page acquisition and reading output, use read_passage to deliver each fresh visible/DOM passage verbatim before obtaining the next. A missing reading duty must first be independently reconciled against the latest admitted user request; calling this tool cannot create that duty. Reading to collect, summarize, save or send material is silent acquisition, not source narration. Use task_material for reusable results. Availability of read_passage does not request reading for unrelated tasks. The mouth plays independently while you inspect/scroll ONE viewport ahead; a second passage waits for the prior delivery. readingProgress records output delivery, NOT article completeness or current visibility. Skip delivered text, retain paragraph order, and do not summarize or claim unread/offscreen text was read. Stop at the requested end or explain inaccessible remainder briefly. A scroll result alone never completes this task. Normal final replies are for finishing, not intermediate reading; do not toggle reply_voice.";
function intent(value) {
  if (
    !value ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !["frame", "text"].includes(key)) ||
    !Number.isSafeInteger(value.frame) ||
    value.frame < 1 ||
    typeof value.text !== "string" ||
    !value.text.trim() ||
    value.text.length > 1500
  )
    throw new DesktopFormatError("Invalid source-bound reading passage.");
  return { frame: value.frame, text: value.text.trim() };
}

const { OutputLane } = require("./harness/output-lane");
class ReadingLane extends OutputLane {
  context() {
    return {
      policy:
        "Prior source-text output only, not article completion/current visibility. queued/interrupted may be partial. Continue at the requested paragraph using CURRENT source evidence.",
      passages: this.rows
        .filter((r) => r.purpose === "reading")
        .slice(-6)
        .map((row) => ({
          id: row.id,
          frame: row.source.frame,
          text: row.text,
          state: row.state,
          channel: row.channel,
        })),
    };
  }
  async submit(value, frame) {
    const passage = intent(value);
    if (passage.frame !== frame)
      throw new DesktopFormatError(
        "Read only the current frame; reacquire stale source text.",
      );
    return super.submit({
      purpose: "reading",
      text: passage.text,
      source: { kind: "screen", frame },
    });
  }
  async start(value) {
    // Recheck duplicates AFTER admission/backpressure, including simultaneous
    // producers. A queued passage is not evidence it was already heard.
    const plain = (text) => text.replace(/\s+/gu, "");
    if (
      this.rows.some(
        (row) =>
          row.purpose === "reading" &&
          row.state === "delivered" &&
          plain(row.text).includes(plain(value.text)),
      )
    )
      throw new DesktopFormatError(
        "That passage was already delivered. Read the next unread source passage, not the same text again.",
      );
    return super.start(value);
  }
}
module.exports = { tool, intent, instructions, ReadingLane };
