// Some models write a tool call as plain text instead of using the tool
// protocol:
//   <tool_result>{"name":"desktop","parameters":{"commands":"scroll 200"}}</tool_result>
// Recognize that shape so the batch still runs and the markup is never read
// aloud or shown as an answer.
const block =
  /<\s*(?:tool_result|tool_call|function_call|invoke)\b[^>]*>([\s\S]*?)<\s*\/\s*(?:tool_result|tool_call|function_call|invoke)\s*>/i;
const names = new Set(["desktop", "ask_user", "assistant"]);

function parseObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function embeddedCall(text) {
  if (typeof text !== "string") return null;
  const match = block.exec(text);
  if (!match) return null;
  const payload = parseObject(match[1].trim());
  if (!payload) return null;
  const name = payload.name ?? payload.function?.name;
  if (!names.has(name)) return null;
  const args = parseObject(
    payload.parameters ??
      payload.arguments ??
      payload.input ??
      payload.function?.arguments,
  );
  if (!args) return null;
  return {
    name,
    args,
    rest: (
      text.slice(0, match.index) + text.slice(match.index + match[0].length)
    ).trim(),
  };
}

// Streaming text that may still turn into tool markup must not reach TTS.
function looksLikeMarkup(text) {
  if (typeof text !== "string") return false;
  const value = text.trimStart();
  if (!value) return false;
  return (
    value.startsWith("<") || /<\s*(?:tool_|function_call|invoke)/i.test(value)
  );
}

module.exports = { embeddedCall, looksLikeMarkup };
