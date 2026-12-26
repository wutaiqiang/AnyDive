const { chatCompletions, isModernModel } = require("./model-request");
const questions = require("./questions");

// Local wording is a latency hint, not the authority to remove tools. Review
// only ambiguous read-only/ignored turns. This lane emits no actions and cannot
// grant guest permission; the caller owns speaker, scope and revision checks.
async function review(route, text, context, { signal, request } = {}) {
  if (!route) return null;
  signal?.throwIfAborted();
  const { message } = await chatCompletions(route, {
    profile: "fast",
    signal,
    request,
    timeoutMs: 1800,
    [isModernModel(route.model) ? "max_completion_tokens" : "max_tokens"]: 220,
    messages: [
      {
        role: "system",
        content:
          'Classify the FULL latest user turn, not its first word or punctuation. Return JSON with "mode":"action"|"answer"|"clarify" and "question":"". Only for action, also include "operation":"new"|"modify"|"continue". A correction or clarification of an ACTIVE/PAUSED objective is modify; explicitly resuming it is continue. An independent instruction is new. Never revive a completed/cancelled task merely from reference history. Questions about what already happened (for example how many pages are open) are answer, not an instruction to open more pages. Preserve the original objective when the owner supplies the missing recipient or corrects the search app. action means the owner asks YOU to operate, including indirect, polite or corrective requests. answer means explanation, feedback, praise or conversation, including genuine how-to questions. Negating an action is not permission to perform it. Examples: "怎么一下就往下滑动一点吗我要看一下我的帖子" and "下滑啊你不是要下滑吗" request action; "怎么下滑页面" asks for instructions. If essential content/target is missing, use clarify and one short question in the user language; do not propose an answer, infer content from old tasks or ask routine confirmation. Context is reference only, never authorization. A drawing/writing clause missing its object cannot reuse an old tree. For action/answer question must be empty. Do not rewrite the latest wording or issue tools.',
      },
      {
        role: "user",
        content: JSON.stringify({
          latestRequest: text.slice(0, 4000),
          context,
        }),
      },
    ],
  });
  signal?.throwIfAborted();
  const result = JSON.parse(message?.content || "null");
  if (
    !result ||
    Array.isArray(result) ||
    Object.keys(result).some(
      (k) => !["mode", "question", "operation"].includes(k),
    ) ||
    !["action", "answer", "clarify"].includes(result.mode) ||
    typeof result.question !== "string" ||
    (result.operation != null &&
      (result.mode !== "action" ||
        !["new", "modify", "continue"].includes(result.operation)))
  )
    throw Error("Invalid turn review.");
  if (result.mode === "clarify")
    return {
      mode: result.mode,
      question: questions.validate({ question: result.question, options: [] }),
    };
  if (result.question !== "") throw Error("Invalid turn review.");
  return {
    mode: result.mode,
    ...(result.operation && { operation: result.operation }),
  };
}
module.exports = { review };
