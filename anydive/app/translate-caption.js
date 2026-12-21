const { languageCode } = require("./languages");
const { chatCompletions } = require("./model-request");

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
  { signal, target = "Simplified Chinese", request = fetch, onPartial } = {},
) {
  const source = String(text || "").trim();
  if (!source) return "";
  if (!route?.base || !route?.model)
    throw Error("Choose a model for live caption translation in Settings.");
  let shown = "";
  const { message } = await chatCompletions(route, {
    profile: "fast",
    messages: [
      { role: "system", content: instructions(target) },
      { role: "user", content: source.slice(0, 1200) },
    ],
    signal,
    timeoutMs: 20000,
    request,
    label: "the translation model",
    errorFor: (status) => Error("Translation request failed (" + status + ")."),
    onText: (partial) => {
      const value = clean(partial);
      if (!value || value === shown) return;
      shown = value;
      onPartial?.(value);
    },
  });
  return clean(contentOf({ choices: [{ message }] }));
}

module.exports = {
  captionLanguage,
  languageName,
  instructions,
  translateCaption,
};
