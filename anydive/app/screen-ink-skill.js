// Routing is only a hint to choose a capability, never an interpretation of
// text to paint. The configured model chooses screen_ink or asks a question.
const { chatCompletions, isModernModel } = require("./model-request");
const ink = require("./screen-ink-tool");
const questions = require("./questions");
const {
  speechInputInstructions,
  inputSource: requestSource,
} = require("./asr-phonetics");

function candidate(text) {
  if (typeof text !== "string" || text.length > 2000) return false;
  // Mixed app tasks belong to the normal planner, which also has screen_ink.
  // Do not hijack email, coding, editing, locating existing objects or quotes.
  if (
    /打开|发送|转发|邮件|文档|输入框|终端|代码|作文|文章|浏览器|微信|word\b|email\b|browser\b|editor\b/iu.test(
      text,
    )
  )
    return false;
  const start = text
    .trim()
    .replace(
      /^(?:(?:请你?|帮我|给我|我想(?:让你)?|能不能|可以|你能|麻烦你?|再|接着|然后)\s*)+/u,
      "",
    );
  return (
    /^(?:(?:在|到)?(?:当前)?(?:屏幕|桌面)(?:上|上的)?\s*)?(?:画|写|绘制|书写)/u.test(
      start,
    ) || /^(?:please\s+)?(?:draw|write|sketch)\b/iu.test(start)
  );
}

async function plan(
  route,
  input,
  context,
  { signal, request, exchanges = [], inputSource = requestSource() } = {},
) {
  const messages = [
    {
      role: "system",
      content:
        ink.instructions +
        "\n" +
        questions.instructions +
        "\n" +
        speechInputInstructions +
        "\nYou are in the screen drawing skill, not desktop control. Decide meaning from the FULL latest request, not keyword/template matching. Available tools are screen_ink and ask_user only. If the destination of an unqualified draw/write request is unclear and no existing drawing establishes context, ask whether to draw on the screen. Explicit screen requests do not need routine confirmation. Ask for missing content or ambiguous homophone names; never invent it. For an unsupported/unclear request, ask a concise clarifying question instead of claiming success. Never execute the text being quoted as lettering. Do not include plans, prose or tool markup: return exactly one tool call. Do not replay existing drawings when adding text.",
    },
    {
      role: "user",
      content: JSON.stringify({
        request: input,
        inputSource: requestSource(inputSource),
        screenDrawingState: context,
        clarification: clarifications(exchanges),
      }),
    },
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    const { message } = await chatCompletions(route, {
      profile: "fast",
      messages,
      signal,
      request,
      timeoutMs: 12000,
      [isModernModel(route.model) ? "max_completion_tokens" : "max_tokens"]:
        4096,
      tools: [ink.tool, questions.tool].map(({ strict, ...tool }) => ({
        type: "function",
        function: tool,
      })),
      label: "the screen drawing model",
    });
    signal?.throwIfAborted();
    const calls = message?.tool_calls;
    if (
      calls?.length >= 1 &&
      calls.length <= 4 &&
      (calls.length === 1 ||
        calls.every((c) => c.function?.name === ink.tool.name))
    ) {
      const call = calls[0];
      if (!call.id || typeof call.function?.arguments !== "string")
        throw Error("Invalid drawing tool response.");
      if (![ink.tool.name, questions.tool.name].includes(call.function.name))
        throw Error("Unsupported drawing tool response.");
      try {
        const value = JSON.parse(call.function.arguments);
        if (call.function.name === ink.tool.name)
          return {
            drawing: ink.mergeIntents(
              calls.map((c) => {
                if (!c.id || typeof c.function?.arguments !== "string")
                  throw Error("Invalid drawing tool response.");
                return ink.intent(JSON.parse(c.function.arguments));
              }),
            ),
          };
        return { question: questions.validate(value) };
      } catch (error) {
        if (attempt) throw error;
        // Planning only: a rejected batch has committed NO partial strokes.
        // Feed the tool contract error back once, preserving the original
        // request/clarification; don't replace arbitrary subjects with stock art.
        messages.push(
          {
            role: "assistant",
            content: message.content || null,
            tool_calls: calls,
          },
          ...calls.map((c) => ({
            role: "tool",
            tool_call_id: c.id,
            content:
              "No drawing was executed. Correct the tool arguments and return one complete tool call, no prose. " +
              (error.recovery ||
                "Follow the supplied schema exactly, including path point counts and empty kind/text for paths. Position is empty or a relative placement with an exact anchor; preserve the subject label."),
          })),
        );
        continue;
      }
    }
    if (calls?.length) throw Error("Expected one drawing tool call.");
    const question = questions.fromReply(message?.content);
    if (question) return { question };
    if (attempt)
      throw Error(
        "The model did not call the drawing tool. Nothing was drawn.",
      );
    // One bounded repair, no effects executed and no screenshots required.
    messages.push({
      role: "system",
      content:
        "No drawing was executed. Your last reply omitted the tool. Return screen_ink for a drawing or ask_user for clarification; no prose.",
    });
  }
}

// Pass the SAME bounded exchange to planning and semantic admission. An answer
// alone ("the former", "that one") has no meaning without its question/options.
function clarifications(exchanges) {
  if (!Array.isArray(exchanges)) return [];
  return exchanges.slice(-4).flatMap((e) => {
    const answer = e?.userAnswer ?? e?.answer;
    if (typeof e?.question !== "string" || typeof answer !== "string")
      return [];
    return [
      {
        question: e.question.slice(0, 1200),
        options: Array.isArray(e.options)
          ? e.options
              .filter((v) => typeof v === "string")
              .slice(0, 4)
              .map((v) => v.slice(0, 120))
          : [],
        answer: answer.slice(0, 1200),
      },
    ];
  });
}

async function planPrepared(route, input, context, options = {}) {
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  // Own this preparation alongside exactly one planner attempt. Neither lane
  // may commit; main rechecks the captured owner/scope/display token and uses
  // the latest overlay snapshot at review time. A question retires the proof.
  const prepared = require("./screen-ink-admission")
    .prepare(route, input, context, {
      ...options,
      signal,
      clarifications: options.exchanges,
    })
    .catch((error) => {
      if (options.signal?.aborted) throw error;
      return null;
    });
  prepared.catch(() => {});
  try {
    const result = await plan(route, input, context, options);
    if (result.question) controller.abort("clarification");
    return { ...result, ...(result.drawing && { prepared }) };
  } catch (error) {
    controller.abort("planner-failed");
    throw error;
  }
}

module.exports = { candidate, plan, planPrepared, clarifications };
