const tool = {
  name: "ask_user",
  description:
    "Ask one concise question when a missing user preference or ambiguous target blocks the task. Only work depending on that answer waits; silence may end waiting but never grants approval or selects an option. Inspect fresh evidence and continue independent authorized work where possible; retain blocked obligations. Preserve the task and completed actions; continue from them after an explicit answer. Do not ask for routine confirmation. Use the user's language. Never request passwords or API keys.",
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
  " Call ask_user before acting when a choice blocks safe progress, especially if several similar controls/results match, an ASR homophone name is ambiguous, two attempts made no progress and fresh evidence/alternative routes cannot resolve the missing information, or the recipient/account is unclear. Ask one concise question about only the missing information, with zero to four visible candidate labels and output nothing else. Never infer missing lettering, recipients or targets from a completed goal. Partial speech is not a choice: wait for the rest before asking; a completed but ambiguous request needs clarification. Do not teach the user how to operate when they asked you to operate. Send options: [] for a free-text answer. Do not click through candidates or repeat guesses. For routine deletion approval, emit the exact delete marker with its next desktop action; the executor asks a single bound confirmation through the conversation, not another model confirmation first. Never put a pending question in a final answer or done command. Wait for the answer, then inspect the current screen and continue without repeating completed actions. Use the final self-corrected choice (for example 'A, no, B' means B); ask again if unclear.";

// Some compatible models ignore ask_user and finish with a direct question.
// Inspect only the completed assistant reply, never screen text, tool output
// or streaming status. A question mark alone (e.g. an article title) is not
// enough. Keep the explanation and choices together for display and speech.
function fromReply(value) {
  if (typeof value !== "string") return;
  const text = value.trim();
  if (!text || text.length > 1200) return;
  const last = text
    .split(/\n\s*\n/u)
    .at(-1)
    .trim();
  if (/^(?:>|```|~~~)/u.test(last)) return;
  const plain = last.replace(/[*_]/gu, "").trim();
  const sentence =
    plain
      .split(/[。！？.!?\n]/u)
      .filter(Boolean)
      .at(-1)
      ?.trim() || "";
  if (
    /(?:^|[，,]\s*)(?:请(?:您|你)?(?:确认|核对|选择|告诉我)(?:$|是否|后|一下|继续|执行|打开|是|哪)|请(?:您|你)?回复[“「"]?确认[”」"]?(?:后)?继续|please confirm\b)/iu.test(
      sentence,
    )
  )
    return { question: text, options: [] };
  if (!/[?？]$/u.test(plain)) return;
  if (/[“”「」『』"`]/u.test(sentence)) return;
  const directed =
    /(?:^|[，,]\s*)(?:请问)?(?:(?:是否|可以|能否)?确认|是否(?:现在|直接|为您|帮你|帮您)?(?:打开|执行|进入)|需要我|要继续吗|继续执行吗|confirm\b)/iu.test(
      sentence,
    ) ||
    /(?:你|您).{0,80}(?:想|希望|需要|选择|选|倾向|要|用|确认|打算|方便|愿意|指的是|说的是|提到的是)|(?:要不要|是否需要|是否继续|可以继续|选.{1,40}还是|保存到哪|使用哪|用哪种)/u.test(
      sentence,
    ) ||
    /(?:你|您)(?:是)?指(?:的)?(?:是|哪)|哪一(?:个|位|条|家|篇|项)|^[^，,。！？?？]{1,20}还是[^，,。！？?？]{1,20}$/u.test(
      sentence,
    ) ||
    /\b(?:(?:would|could|can|will|do|did|are) you\b|(?:should|shall|may|can) (?:I|we)\b|which\b.{0,80}\b(?:prefer|choose|want|use)\b|where\b.{0,60}\b(?:save|put|store)\b)/iu.test(
      sentence,
    );
  if (directed) return { question: text, options: [] };
}
function spoken(value) {
  const { question, options } = validate(value);
  const missing = options.filter((option) => !question.includes(option));
  return question + (missing.length ? "\n" + missing.join("；") + "。" : "");
}
function validate(value) {
  // Compatible providers sometimes omit the empty choices array. This is a
  // free-text question, NOT a default answer/approval. Explicit invalid values
  // remain protocol errors.
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !Object.hasOwn(value, "options")
  )
    value = { ...value, options: [] };
  if (
    !value ||
    Object.keys(value).some((k) => !["question", "options"].includes(k)) ||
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
  constructor(
    changed,
    { timeoutMs = 45000, maxWaitMs = 120000, clock = performance } = {},
  ) {
    this.changed = changed;
    this.timeoutMs = timeoutMs;
    this.maxWaitMs = maxWaitMs;
    this.clock = clock;
  }
  ask(value, signal, { kind = "clarification", persistent = false } = {}) {
    const question = validate(value);
    if (this.pending) return Promise.reject(Error("Question already pending."));
    if (signal?.aborted) return Promise.reject(signal.reason);
    const speech = new AbortController();
    const reply = new Promise((resolve, reject) => {
      const abort = () => this.cancel();
      const pending = (this.pending = {
        ...question,
        kind,
        // A visible recovery question is a deliberate handoff to the owner,
        // not a timed retry gate. Only the harness can request persistence;
        // the model tool schema cannot grant itself an unlimited wait.
        persistent: kind === "recovery" && persistent === true,
        signal: speech.signal,
        deadline: this.clock.now() + this.maxWaitMs,
        settle: (error, answer, state = error ? "cancelled" : "answered") => {
          if (this.pending !== pending) return;
          clearTimeout(this.timer);
          this.timer = null;
          signal?.removeEventListener("abort", abort);
          this.pending = null;
          // Retire only this question's audio, synchronously with its state.
          // A completed task's normal result reply has a different lifetime.
          speech.abort(state);
          this.changed(null, state, question);
          if (error) reject(error);
          else resolve(answer);
        },
      });
      signal?.addEventListener("abort", abort, { once: true });
      this.touch(pending);
      this.changed(question, "waiting");
    });
    return Object.assign(reply, { speechSignal: speech.signal });
  }
  touch(pending = this.pending) {
    if (!pending || this.pending !== pending) return false;
    clearTimeout(this.timer);
    if (pending.persistent) return true;
    const delay = Math.max(
      0,
      Math.min(this.timeoutMs, pending.deadline - this.clock.now()),
    );
    this.timer = setTimeout(() => this.expire(pending), delay);
    this.timer.unref?.();
    return true;
  }
  expire(pending = this.pending) {
    if (!pending || this.pending !== pending) return false;
    const error = Object.assign(
      new DOMException("Question expired without an answer", "AbortError"),
      { questionExpired: true },
    );
    pending.settle(error, undefined, "timeout");
    return true;
  }
  answer(text, pending = this.pending) {
    if (
      !pending ||
      this.pending !== pending ||
      typeof text !== "string" ||
      !text.trim()
    )
      return false;
    pending.settle(null, text.trim().slice(0, 12000));
    return true;
  }
  cancel(reason = "cancelled", pending = this.pending) {
    if (!pending || this.pending !== pending) return false;
    pending.settle(
      new DOMException("Question " + reason, "AbortError"),
      undefined,
      reason,
    );
    return true;
  }
}
module.exports = { Questions, tool, instructions, validate, spoken, fromReply };
