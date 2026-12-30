// Some models write a tool call as plain text instead of using the tool
// protocol:
//   <tool_result>{"name":"desktop","parameters":{"commands":"scroll 200"}}</tool_result>
//   <｜｜DSML｜｜ invoke name="desktop">{"commands":"click 10,20"}</｜｜DSML｜｜ parameter>
//   {"commands":"scroll 200","focusedApp":"Microsoft Edge"}
// Recognize those shapes so the batch still runs and the markup is never read
// aloud or shown as an answer.
const block =
  /<\s*(?:tool_result|tool_call|function_call|invoke)\b[^>]*>([\s\S]*?)<\s*\/\s*(?:tool_result|tool_call|function_call|invoke)\s*>/i;
const names = new Set([
  "desktop",
  "ask_user",
  "assistant",
  "screen_ink",
  "visual_hint",
  "scene_watch",
  "media_context",
  "read_passage",
  "task_material",
  "task_data",
  "task_files",
  "await_user_action",
]);
const dsml = /｜｜\s*DSML\s*｜｜/;
const dsmlTag = /<[^<>]*DSML[^<>]*>/g;
const wrapperTag =
  /<\/?\s*(?:tool_result|tool_call|function_call|invoke|parameter|calls|function_calls)\b[^<>]*>/gi;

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

// Every balanced JSON object in plain text, skipping strings correctly.
function objects(text) {
  const found = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    let depth = 0,
      inString = false,
      escaped = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        const value = parseObject(text.slice(i, j + 1));
        if (value) found.push({ start: i, end: j + 1, value });
        i = j;
        break;
      }
    }
  }
  return found;
}

function argsOf(value) {
  const args =
    parseObject(value.parameters) ||
    parseObject(value.arguments) ||
    parseObject(value.input) ||
    parseObject(value.function?.arguments);
  if (args) return args;
  return typeof value.commands === "string" || Array.isArray(value.actions)
    ? value
    : null;
}

function stripMarkup(text, start, end) {
  return (text.slice(0, start) + "\n" + text.slice(end))
    .replace(dsmlTag, " ")
    .replace(wrapperTag, " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

function embeddedCall(text) {
  if (typeof text !== "string") return null;
  const match = block.exec(text);
  if (match) {
    const payload = parseObject(match[1].trim());
    const name = payload?.name ?? payload?.function?.name;
    if (payload && names.has(name)) {
      const args = argsOf(payload);
      if (args) {
        return {
          name,
          args,
          rest: (
            text.slice(0, match.index) +
            text.slice(match.index + match[0].length)
          ).trim(),
        };
      }
    }
  }
  // DeepSeek DSML markup or a bare arguments object in the message text.
  if (
    !dsml.test(text) &&
    !/^\s*\{\s*"(?:commands|actions|expect|target|name)"/.test(text)
  )
    return null;
  for (const found of objects(text)) {
    const value = found.value;
    const name = value.name ?? value.function?.name;
    if (name && !names.has(name)) continue;
    const args = argsOf(value);
    if (
      !args ||
      (name === "read_passage"
        ? !Number.isSafeInteger(args.frame) || typeof args.text !== "string"
        : name === "media_context"
          ? !Number.isInteger(args.seconds)
          : name === "scene_watch"
            ? !["start", "stop"].includes(args.action)
            : name === "visual_hint"
              ? typeof args.target !== "string"
              : name === "screen_ink"
                ? !Array.isArray(args.requests)
                : !(
                    typeof args.commands === "string" && args.commands.trim()
                  ) && !Array.isArray(args.actions))
    )
      continue;
    return {
      name: name ?? "desktop",
      args,
      rest: stripMarkup(text, found.start, found.end),
    };
  }
  return null;
}

// Streaming text that may still turn into tool markup must not reach TTS.
function looksLikeMarkup(text) {
  if (typeof text !== "string") return false;
  const value = text.trimStart();
  if (!value) return false;
  return (
    value.startsWith("<") ||
    /<\s*(?:tool_|function_call|invoke)/i.test(value) ||
    dsml.test(value) ||
    /^\{\s*"(?:commands|actions|expect|target|name)"\s*:/.test(value)
  );
}

module.exports = { embeddedCall, looksLikeMarkup };
