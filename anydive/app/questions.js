const tool = {
  name: "ask_user",
  description:
    "Ask one concise question when a missing user preference or ambiguous target blocks the task. This pauses actions until the user answers. Preserve the task and completed actions; continue from them after the answer. Do not ask for routine confirmation. Use the user's language. Never request passwords or API keys.",
  parameters: {
    type: "object",
    properties: {
      question: { type: "string" },
      options: { type: "array", items: { type: "string" } },
    },
    required: ["question", "options"],
    additionalProperties: false,
  },
};
const instructions =
  " When a missing user choice prevents safe progress, call ask_user with one clear question and zero to four short options. Wait for the actual answer before any further action. A question is not task completion. After the answer, inspect the current screen and continue the original task without repeating completed actions. Spoken answers may include self-corrections: use the user's final explicit choice (for example 'A, no, B' means B). Ask again if the final choice remains unclear.";
function spoken(value) {
  const { question, options } = validate(value);
  const missing = options.filter((option) => !question.includes(option));
  return question + (missing.length ? "\n" + missing.join("；") + "。" : "");
}
function validate(value) {
  if (
    !value ||
    typeof value.question !== "string" ||
    !value.question.trim() ||
    value.question.length > 1200 ||
    !Array.isArray(value.options) ||
    value.options.length > 4 ||
    value.options.some(
      (v) => typeof v !== "string" || !v.trim() || v.length > 120,
    )
  )
    throw Error("Invalid question from model.");
  return {
    question: value.question.trim(),
    options: [...new Set(value.options.map((s) => s.trim()))],
  };
}
class Questions {
  constructor(changed) {
    this.changed = changed;
  }
  ask(value, signal) {
    const question = validate(value);
    if (this.pending) return Promise.reject(Error("Question already pending."));
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const abort = () => this.cancel();
      this.pending = {
        ...question,
        settle: (error, answer) => {
          signal?.removeEventListener("abort", abort);
          this.pending = null;
          this.changed(null, error ? "cancelled" : "answered");
          if (error) reject(error);
          else resolve(answer);
        },
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.changed(question, "waiting");
    });
  }
  answer(text) {
    if (!this.pending || typeof text !== "string" || !text.trim()) return false;
    this.pending.settle(null, text.trim().slice(0, 12000));
    return true;
  }
  cancel() {
    this.pending?.settle(new DOMException("Question cancelled", "AbortError"));
  }
}
module.exports = { Questions, tool, instructions, validate, spoken };
