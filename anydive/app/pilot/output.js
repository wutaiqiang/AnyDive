// Convert a streaming model delta into text that is useful on screen.
// Tool arguments arrive as a partial JSON object such as
// {"commands":"click 100,200\ninspect"}. Decode the commands string as soon as
// enough of it is complete so the internal trace shows readable command lines
// instead of escaped JSON.
function toolText(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  if (raw.trimStart().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.commands === "string") return parsed.commands;
    } catch {}
    const match = /^\s*\{\s*"commands"\s*:\s*"([\s\S]*)$/.exec(raw);
    if (match) {
      let body = match[1],
        end = -1;
      for (let i = 0; i < body.length; i++) {
        if (body[i] === "\\") {
          i++;
          continue;
        }
        if (body[i] === '"') {
          end = i;
          break;
        }
      }
      if (end >= 0) body = body.slice(0, end);
      // Do not include an escape sequence that is still being streamed.
      if (/(^|[^\\])(?:\\\\)*\\$/.test(body)) body = body.slice(0, -1);
      if (/\\u[0-9a-fA-F]{0,3}$/.test(body))
        body = body.slice(0, body.lastIndexOf("\\u"));
      try {
        return JSON.parse('"' + body + '"');
      } catch {}
    }
  }
  return raw;
}

function readable(update) {
  if (!update || typeof update !== "object") return "";
  if (update.kind === "tool") return toolText(update.text);
  return typeof update.text === "string" ? update.text : "";
}

module.exports = { readable, toolText };
