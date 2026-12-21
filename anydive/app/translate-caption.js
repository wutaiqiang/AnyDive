const { languageCode } = require("./languages");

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

async function translateCaption(
  route,
  text,
  { signal, target = "Simplified Chinese", request = fetch } = {},
) {
  const source = String(text || "").trim();
  if (!source) return "";
  if (!route?.base || !route?.model)
    throw Error("Choose a model for live caption translation in Settings.");
  const url = route.base.replace(/\/+$/, "") + "/chat/completions";
  const timeout = AbortSignal.timeout(20000);
  const response = await request(url, {
    method: "POST",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      "Content-Type": "application/json",
      ...(route.key && route.host !== "ollama"
        ? { Authorization: "Bearer " + route.key }
        : {}),
    },
    body: JSON.stringify({
      model: route.model,
      stream: false,
      messages: [
        { role: "system", content: instructions(target) },
        { role: "user", content: source.slice(0, 1200) },
      ],
    }),
  });
  if (!response.ok)
    throw Error("Translation request failed (" + response.status + ").");
  const data = await response.json();
  return clean(contentOf(data));
}

module.exports = {
  captionLanguage,
  languageName,
  instructions,
  translateCaption,
};
