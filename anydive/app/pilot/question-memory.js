const { createHash } = require("node:crypto");
const normalize = (text) =>
  String(text || "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, " ");

// Scheduling memory, not an approval store. Named candidates can identify a
// pending choice despite reordered options/paraphrasing. Generic yes/no
// options cannot identify a missing field or transfer consent to another one.
// Free-text questions have no structured field ID: retain exact normalized
// identity rather than guessing two different missing fields are equivalent.
class QuestionMemory {
  constructor(
    memory,
    token,
    { reset = false, clock = () => performance.now() } = {},
  ) {
    const previous = memory?.questionMemory;
    this.state =
      !reset &&
      previous &&
      previous?.scope === token?.scope &&
      previous?.goalId === token?.goalId
        ? previous
        : { scope: token?.scope, goalId: token?.goalId, rows: [] };
    if (memory) memory.questionMemory = this.state;
    this.clock = clock;
  }
  key(value, obligationId = "goal") {
    const options = [...new Set((value.options || []).map(normalize))].sort();
    const generic = options.some((option) =>
      /^(?:yes|no|ok|okay|confirm|cancel|continue|skip|allow|deny|是|否|好|好的|确认|确定|取消|继续|跳过|允许|拒绝)[。.!！]?$/iu.test(
        option,
      ),
    );
    return createHash("sha256")
      .update(
        JSON.stringify([
          this.state.scope,
          this.state.goalId,
          obligationId,
          options.length && !generic
            ? ["candidates", options]
            : ["text", normalize(value.question), options],
        ]),
      )
      .digest("hex")
      .slice(0, 24);
  }
  get(key) {
    return this.state.rows.find((row) => row.key === key);
  }
  begin(key, value) {
    if (this.get(key) || this.state.rows.length >= 32) return false;
    this.state.rows.push({
      key,
      state: "unanswered",
      question: value.question,
      options: [...(value.options || [])],
      askedAt: Math.round(this.clock()),
    });
    return true;
  }
  answer(key, reply) {
    const row = this.get(key);
    if (!row || typeof reply !== "string" || !reply.trim()) return false;
    Object.assign(row, {
      state: "answered",
      answer: reply,
      answeredAt: Math.round(this.clock()),
    });
    return true;
  }
}
module.exports = { QuestionMemory };
