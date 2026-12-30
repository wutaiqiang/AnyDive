// Keep exact recent tool/receipt pairs in addition to the authoritative latest
// checkpoint. Never retain old screenshots, unmatched calls or other goals.
const { createHash } = require("node:crypto");
class ChatHistory {
  constructor() {
    this.clear();
  }
  clear() {
    this.generation = (this.generation || 0) + 1;
    this.key = null;
    this.rows = [];
    this.pending = null;
  }
  prepare(base, times, input = []) {
    if (base.memoryOnly) return [];
    if (
      !times.taskId ||
      base.tool_choice === "none" ||
      base.inkOnly ||
      base.localOnly
    ) {
      this.clear();
      return [];
    }
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          times.taskId,
          times.revision,
          times.displayRevision,
          times.screen,
          base.model,
          base.instructions,
          base.tool_choice,
          base.desktopProtocol,
          base.allowQuestions,
          base.allowTaskTools,
          base.allowTaskMaterials,
          base.allowReadPassage,
          base.allowAssistant,
          base.allowInk,
          base.allowLocate,
          base.allowObservation,
          base.allowMedia,
          process.env.ANYDIVE_DESKTOP_PROTOCOL,
        ]),
      )
      .digest("hex");
    if (key !== this.key) {
      this.clear();
      this.key = key;
    }
    this.generation++;
    const call = this.pending?.tool_calls[0];
    const receipt = input.find(
      (row) =>
        ["function_call_output", "custom_tool_call_output"].includes(
          row.type,
        ) &&
        row.call_id === call?.id &&
        typeof row.output === "string",
    );
    if (call && receipt) {
      const pair = [
        this.pending,
        { role: "tool", tool_call_id: call.id, content: receipt.output },
      ];
      if (JSON.stringify(pair).length <= 12000) {
        this.rows.push(pair);
        this.rows = this.rows.slice(-2);
      }
    } else if (this.pending) {
      // A new input without the expected receipt is a steer/restart, not an
      // invitation to complete a stale call using invented output.
      this.rows = [];
    }
    this.pending = null;
    times.historyPairs = this.rows.length;
    return structuredClone(this.rows.flat());
  }
  remember(message, generation = this.generation) {
    if (generation !== this.generation) return;
    this.pending = null;
    if (!this.key || message?.tool_calls?.length !== 1) return;
    const call = message.tool_calls[0];
    if (
      !call.id ||
      call.type !== "function" ||
      typeof call.function?.arguments !== "string"
    )
      return;
    const row = {
      role: "assistant",
      content: typeof message.content === "string" ? message.content : null,
      tool_calls: structuredClone(message.tool_calls),
    };
    if (JSON.stringify(row).length <= 10000) this.pending = row;
  }
}
module.exports = { ChatHistory };
