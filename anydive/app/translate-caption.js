const { languageCode } = require("./languages");
const reasoning = require("./pilot/reasoning");
const { readMessage } = require("./chat-stream");

// The subtitle target follows the assistant's command language, falling back
// to the interface language when the command language is "auto".
function captionLanguage(config = {}, fallback = "en") {
  const wanted = languageCode(config.language);
  if (wanted !== "auto") return wanted;
  const ui = languageCode(config.interfaceLanguage);
  return ui !== "auto" ? ui : fallback;
}

function languageName(code) {
  const value = String(code || "").replace(/_/g, "-");
  if (!value || value === "auto") return "English";
  try {
    const name = new Intl.DisplayNames(["en"], {
      type: "language",
      fallback: "none",
    }).of(value);
    if (name) return name;
  } catch {}
  return value;
}

function instructions(target) {
  return (
    "You translate spoken video subtitles into " +
    target +
    ". Reply with the translation alone: no quotes, notes, labels or original text. " +
    "Keep names, numbers and technical terms accurate. If the text is already in " +
    target +
    ", repeat it unchanged."
  );
}

function contentOf(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("");
  return "";
}

function clean(text) {
  return String(text || "")
    .replace(/^\s*(?:translation|subtitle|译文|翻译|字幕)\s*[:：]\s*/iu, "")
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}

// A caption line is a short, mechanical translation. Disable thinking where
// the route supports it and cap output so a slow reasoning pass cannot make
// every subtitle wait seconds behind the video.
function fastOptions(route) {
  const out = {};
  const host = route?.host || "compatible";
  const model = String(route?.model || "");
  try {
    const rule = reasoning.describe(host, model);
    const effort = reasoning.allowed(rule, "none")
      ? "none"
      : rule.levels.length
        ? rule.levels[0]
        : null;
    if (effort) Object.assign(out, reasoning.fields({ host, model, effort }));
  } catch {}
  out.temperature = 0;
  const modern = /^(openai\/)?(gpt-[56]|o[134])/.test(model);
  out[modern ? "max_completion_tokens" : "max_tokens"] = 512;
  return out;
}

async function translateCaption(
  route,
  text,
  { signal, target = "Simplified Chinese", request = fetch, onPartial } = {},
) {
  const source = String(text || "").trim();
  if (!source) return "";
  if (!route?.base || !route?.model)
    throw Error("Choose a model for live caption translation in Settings.");
  const url = route.base.replace(/\/+$/, "") + "/chat/completions";
  const timeout = AbortSignal.timeout(20000);
  const limit = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const stream = route.host !== "ollama";
  const response = await request(url, {
    method: "POST",
    redirect: "error",
    signal: limit,
    headers: {
      "Content-Type": "application/json",
      ...(route.key && route.host !== "ollama"
        ? { Authorization: "Bearer " + route.key }
        : {}),
    },
    body: JSON.stringify({
      model: route.model,
      stream,
      messages: [
        { role: "system", content: instructions(target) },
        { role: "user", content: source.slice(0, 1200) },
      ],
      ...fastOptions(route),
    }),
  });
  if (!response.ok)
    throw Error("Translation request failed (" + response.status + ").");
  let shown = "";
  const message = await readMessage(
    response,
    limit,
    (partial) => {
      const value = clean(partial);
      if (!value || value === shown) return;
      shown = value;
      onPartial?.(value);
    },
    "the translation model",
  );
  return clean(contentOf({ choices: [{ message }] }));
}

module.exports = {
  captionLanguage,
  languageName,
  instructions,
  fastOptions,
  translateCaption,
};
