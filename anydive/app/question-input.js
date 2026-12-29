// This lane classifies admitted input, never authorizes an OS effect. An
// option button is already scoped to its question by the IPC caller. Free
// language can be a correction/new task, not necessarily the awaited answer.
const plain = (value) =>
  value
    .trim()
    .replace(/[。.!！?？]+$/u, "")
    .trim();
function directReply(text, pending, explicit) {
  const value = plain(text);
  const options = pending.options || [];
  const option = options.find((row) => plain(row) === value);
  if (option) return option;
  if (explicit) return null; // A stale/forged button is not a free-text answer.
  if (pending.kind === "deletion") {
    if (/^(?:确认|确认删除|确定删除|删除|delete|confirm)$/iu.test(value))
      return options[1];
    if (/^(?:不删除|不要删除|取消删除|不|否|no)$/iu.test(value))
      return options[0];
    return null;
  }
  // Short choices are protocol syntax, not a growing list of task verbs.
  const index = ["前者", "后者"].indexOf(value);
  if (options.length === 2 && index >= 0) return options[index];
  const ordinal = /^(?:第)?([1-4一二三四])(?:个|项)?$/u.exec(value);
  if (ordinal) {
    const n = "一二三四".indexOf(ordinal[1]);
    return options[n < 0 ? Number(ordinal[1]) - 1 : n] || null;
  }
  if (
    /^(?:是|是的|好|好的|确认|确定|不是|否|不|yes|no|ok|confirm)$/iu.test(value)
  )
    return text.trim();
  return null;
}

class QuestionInput {
  constructor(questions) {
    this.questions = questions;
  }
  async route(
    text,
    { explicit = false, classify, beforeAnswer, instruction } = {},
  ) {
    const pending = this.questions.pending;
    if (!pending) return "retired";
    this.controller?.abort();
    const controller = (this.controller = new AbortController());
    const signal = AbortSignal.any([pending.signal, controller.signal]);
    const current = () => !signal.aborted && this.questions.pending === pending;
    this.questions.touch(pending);
    let answer = directReply(text, pending, explicit);
    if (!answer && explicit) return "invalid-option";
    if (!answer && pending.kind !== "deletion") {
      try {
        // Race even a non-cooperative test/provider adapter against retirement.
        const result = await require("./visual-lanes").abortable(
          Promise.resolve().then(() => classify?.(text, pending, signal)),
          signal,
        );
        if (result === "reply") answer = text.trim();
      } catch (error) {
        if (!current()) return "retired";
        // Unavailable routing is NOT consent. Normal turn review sees the
        // original wording; the caller retains the unanswered question.
      }
    }
    if (!current()) return "retired";
    if (answer) {
      await beforeAnswer?.(pending);
      if (!current()) return "retired";
      this.questions.answer(answer, pending);
      return "answered";
    }
    this.questions.cancel("superseded", pending);
    await instruction(text, pending);
    return "instruction";
  }
}
module.exports = { QuestionInput, directReply };
