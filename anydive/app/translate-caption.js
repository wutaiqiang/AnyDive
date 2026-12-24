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
    "You read the spoken subtitle from a screenshot of the bottom part of a video " +
    "and translate it into " +
    target +
    ". The subtitle is usually centered near the bottom of the video, often " +
    "white text with a dark outline or a dark background bar. Ignore browser " +
    "chrome, player controls, page titles, channel names, comments, logos, " +
    "signs and unrelated text elsewhere in the video picture. Any dark rounded " +
    "box showing an earlier " +
    target +
    " line is AnyDive's own caption overlay: ignore it completely and read only " +
    "the video's original subtitle. Translate for natural, fluent spoken " +
    target +
    " that sounds like continuous dialogue, not a word-for-word fragment. " +
    "If the current subtitle continues the previous one, continue the previous " +
    "translation smoothly in the same voice and style; preserve pronouns, " +
    "tense, names and technical terms across lines. Do not re-translate or " +
    "repeat earlier lines. Reply with only " +
    "the translated subtitle in " +
    target +
    ", with no source line, labels, quotes, explanation or Markdown. " +
    "If the subtitle is unchanged from the previous one provided below, reply exactly: SAME\n" +
    "If no subtitle is visible, reply exactly: NONE\n" +
    "Keep names, numbers and technical terms accurate and consistent across " +
    "lines. If the subtitle is already in " +
    target +
    ", repeat it unchanged."
  );
}

function promptText(context, previousSource, previousTranslation) {
  const lines = (Array.isArray(context) ? context : [])
    .slice(-4)
    .filter(
      (item) =>
        typeof item?.translation === "string" && item.translation.trim(),
    )
    .map((item) => {
      const source = typeof item.source === "string" ? item.source.trim() : "";
      return (
        "- " +
        (source ? source.slice(0, 200) + " => " : "") +
        item.translation.trim().slice(0, 200)
      );
    });
  const parts = [];
  if (lines.length)
    parts.push(
      "Previous translated lines for context only (do not repeat them):\n" +
        lines.join("\n"),
    );
  if (previousSource)
    parts.push(
      "Previous subtitle:\n" + String(previousSource).trim().slice(0, 300),
    );
  if (previousTranslation)
    parts.push(
      "Previous translation:\n" +
        String(previousTranslation).trim().slice(0, 300),
    );
  parts.push(
    "Read the subtitle in this screenshot and reply with only its translation.",
  );
  return parts.join("\n\n");
}

function textInstructions(target) {
  return (
    "You translate live video dialogue into natural, fluent spoken " +
    target +
    " that sounds like continuous conversation, not a word-for-word " +
    "fragment. The new line may be part of a longer sentence: continue the " +
    "previous translation smoothly and keep pronouns, tense, names and " +
    "technical terms consistent. Use previous lines only as context; do not " +
    "re-translate or repeat them. Reply with only the translated line in " +
    target +
    ", with no source line, labels, explanation or Markdown. " +
    "If the new line repeats the previous source line, reply exactly: " +
    "SAME\n" +
    "If there is no speech, reply exactly: NONE\n" +
    "If the new line is already in " +
    target +
    ", repeat it unchanged."
  );
}

function textPrompt(context, previousSource, text, previousTranslation) {
  const lines = (Array.isArray(context) ? context : [])
    .slice(-4)
    .filter(
      (item) =>
        typeof item?.translation === "string" && item.translation.trim(),
    )
    .map((item) => {
      const source = typeof item.source === "string" ? item.source.trim() : "";
      return (
        "- " +
        (source ? source.slice(0, 200) + " => " : "") +
        item.translation.trim().slice(0, 200)
      );
    });
  const parts = [];
  if (lines.length)
    parts.push(
      "Previous translated lines for context only (do not repeat them):\n" +
        lines.join("\n"),
    );
  if (previousSource)
    parts.push(
      "Previous line:\n" + String(previousSource).trim().slice(0, 300),
    );
  if (previousTranslation)
    parts.push(
      "Previous translation:\n" +
        String(previousTranslation).trim().slice(0, 300),
    );
  parts.push(
    "New spoken line:\n" +
      clean(text) +
      "\nReply with only the translation of this new line.",
  );
  return parts.join("\n\n");
}

function clean(text) {
  return (
    String(text || "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 600)
  );
}

const sourceLabel =
  /^\s*(?:source|original|subtitle|原文|字幕)\s*[:：]\s*(.*)$/i;
const translationLabel =
  /^\s*(?:translation|translated|译文|翻译)\s*[:：]\s*(.*)$/i;
const delimiterLine = /^\s*-{3,}\s*$/;

function parseLabeled(text) {
  let source = "";
  let translation = "";
  let section = "";
  for (const raw of String(text || "")
    .replace(/\r/g, "")
    .split("\n")) {
    const line = raw.trim();
    const s = sourceLabel.exec(line);
    const t = translationLabel.exec(line);
    if (s) {
      section = "source";
      source += (source ? " " : "") + s[1];
      continue;
    }
    if (t) {
      section = "translation";
      translation += (translation ? " " : "") + t[1];
      continue;
    }
    if (!line) continue;
    if (section === "source") source += (source ? " " : "") + line;
    else if (section === "translation")
      translation += (translation ? " " : "") + line;
  }
  if (!translation) {
    const inline =
      /^\s*(?:source|original|subtitle|原文|字幕)\s*[:：]\s*(.*?)\s*(?:translation|translated|译文|翻译)\s*[:：]\s*(.*)$/is.exec(
        String(text || "").replace(/\r/g, ""),
      );
    if (inline)
      return { source: clean(inline[1]), translation: clean(inline[2]) };
  }
  return { source: clean(source), translation: clean(translation) };
}

function parseDelimited(text) {
  const lines = String(text || "")
    .replace(/\r/g, "")
    .split("\n");
  const index = lines.findIndex((line) => delimiterLine.test(line.trim()));
  if (index < 0) return { source: "", translation: "" };
  return {
    source: clean(lines.slice(0, index).join(" ")),
    translation: clean(lines.slice(index + 1).join(" ")),
  };
}

function statusOf(text) {
  const first = String(text || "")
    .trim()
    .replace(/^```[a-z]*\s*/i, "")
    .split("\n")[0]
    .replace(/[.。!！\s]+$/u, "")
    .toUpperCase();
  if (first === "SAME" || first === "UNCHANGED") return "same";
  if (first === "NONE" || first === "NO SUBTITLE" || first === "NO SUBTITLES")
    return "none";
  return "";
}
const statusPrefixes = [
  "same",
  "unchanged",
  "none",
  "no subtitle",
  "no subtitles",
];
const labelHeaders = [
  "source:",
  "source：",
  "original:",
  "original：",
  "subtitle:",
  "subtitle：",
  "translation:",
  "translation：",
  "translated:",
  "translated：",
  "原文:",
  "原文：",
  "字幕:",
  "字幕：",
  "译文:",
  "译文：",
  "翻译:",
  "翻译：",
];
function statusPrefix(text) {
  const value = String(text || "")
    .trim()
    .replace(/^```[a-z]*\s*/i, "")
    .toLowerCase();
  if (!value) return true;
  const first = value.split("\n")[0].replace(/[.。!！\s]+$/u, "");
  if (statusPrefixes.includes(first)) return true;
  if (
    statusPrefixes.some(
      (word) => word.startsWith(value) || word.startsWith(first),
    )
  )
    return true;
  // Legacy SOURCE/TRANSLATION replies are still accepted. Keep a bare or
  // partially streamed label ("SOUR", "TRANSLATION:") out of the caption.
  const head = value.split("\n")[0].trim();
  if (head.includes(":") || head.includes("："))
    return labelHeaders.includes(head);
  return labelHeaders.some((header) => header.startsWith(head));
}

// Parses the model's final reply into { source, translation, same, none }.
function parseCaptionReply(raw) {
  const text = String(raw || "")
    .replace(/^```[a-z]*\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  if (!text) return { source: "", translation: "", none: true };
  const status = statusOf(text);
  if (status === "same") return { source: "", translation: "", same: true };
  if (status === "none") return { source: "", translation: "", none: true };
  const labeled = parseLabeled(text);
  if (labeled.translation) return labeled;
  if (labeled.source) return { source: labeled.source, translation: "" };
  const delimited = parseDelimited(text);
  if (delimited.translation) return delimited;
  try {
    const data = JSON.parse(text);
    const source = clean(data?.source ?? data?.original ?? "");
    const translation = clean(data?.translation ?? data?.translated ?? "");
    if (translation) return { source, translation };
  } catch {}
  return { source: "", translation: clean(text) };
}

// Extracts the part of a streamed reply that is already usable. A direct
// translation can be shown immediately; legacy SOURCE/TRANSLATION replies are
// still accepted so older prompts and gateway habits keep working.
function parseCaptionPartial(raw) {
  const text = String(raw || "");
  if (!text.trim()) return null;
  if (statusPrefix(text)) return null;
  const labeled = parseLabeled(text);
  if (labeled.source && !labeled.translation) return null;
  if (labeled.translation) return labeled;
  const delimited = parseDelimited(text);
  if (delimited.translation) return delimited;
  return { source: "", translation: clean(text) };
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

async function translateCaption(
  route,
  image,
  {
    signal,
    target = "Simplified Chinese",
    request = fetch,
    onPartial,
    context,
    previousSource,
    previousTranslation,
  } = {},
) {
  const picture = (
    typeof image === "string" ? image : String(image?.url || "")
  ).trim();
  if (!picture) return { source: "", translation: "", none: true };
  if (!route?.base || !route?.model)
    throw Error(
      "Choose a vision model for live caption translation in Settings.",
    );
  let shown = "";
  const { message } = await chatCompletions(route, {
    profile: "fast",
    messages: [
      { role: "system", content: instructions(target) },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: promptText(context, previousSource, previousTranslation),
          },
          { type: "image_url", image_url: { url: picture } },
        ],
      },
    ],
    signal,
    timeoutMs: 20000,
    request,
    label: "the caption vision model",
    errorFor: (status) =>
      Error("Caption translation request failed (" + status + ")."),
    onText: (partial) => {
      const value = parseCaptionPartial(partial);
      if (!value || value.translation === shown) return;
      shown = value.translation;
      onPartial?.(value);
    },
  });
  return parseCaptionReply(contentOf({ choices: [{ message }] }));
}

// Translate a line of speech produced by the audio ASR path instead of
// reading subtitles from a screenshot. The source text is already known, so
// the caller keeps it when the model only returns the translation.
async function translateText(
  route,
  text,
  {
    signal,
    target = "Simplified Chinese",
    request = fetch,
    onPartial,
    context,
    previousSource,
    previousTranslation,
  } = {},
) {
  const said = clean(text);
  if (!said) return { source: "", translation: "", none: true };
  if (!route?.base || !route?.model)
    throw Error("Choose a model for live caption translation in Settings.");
  let shown = "";
  const { message } = await chatCompletions(route, {
    profile: "fast",
    messages: [
      { role: "system", content: textInstructions(target) },
      {
        role: "user",
        content: textPrompt(context, previousSource, said, previousTranslation),
      },
    ],
    signal,
    timeoutMs: 20000,
    request,
    label: "the caption model",
    errorFor: (status) =>
      Error("Caption translation request failed (" + status + ")."),
    onText: (partial) => {
      const value = parseCaptionPartial(partial);
      if (!value || value.translation === shown) return;
      shown = value.translation;
      onPartial?.({
        source: value.source || said,
        translation: value.translation,
      });
    },
  });
  const reply = parseCaptionReply(contentOf({ choices: [{ message }] }));
  if (reply.same || reply.none) return reply;
  return { ...reply, source: reply.source || said };
}

// One-shot translation of the current webpage or article. Unlike the live
// caption prompt, this reads a page snapshot once and returns readable prose;
// there is no continuous screen polling.
const pageInstructions = (target) =>
  "You translate a webpage into natural, fluent " +
  target +
  ". You receive its title, description, headings and the beginning of its " +
  "text. Preserve the reading order: title first, then the main content in " +
  "clear paragraphs. Omit site navigation, cookie/consent banners, ads and " +
  "repeated menu labels. Keep names, numbers and technical terms accurate. " +
  "Reply with only the translation in " +
  target +
  ", with no source text, labels, explanation or Markdown fences.";

function pageSource(page) {
  const parts = [];
  if (page?.title) parts.push("Title: " + page.title);
  if (page?.description) parts.push("Description: " + page.description);
  if (Array.isArray(page?.headings) && page.headings.length)
    parts.push(
      "Headings:\n" +
        page.headings
          .slice(0, 8)
          .map((heading) => "- " + heading)
          .join("\n"),
    );
  if (page?.text) parts.push("Text:\n" + String(page.text).slice(0, 1800));
  return parts.join("\n\n").trim();
}

function cleanPage(value) {
  return (
    String(value || "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 4000)
  );
}

async function translatePage(
  route,
  page,
  { signal, target = "Simplified Chinese", request = fetch } = {},
) {
  const source = pageSource(page);
  if (!source) return { source: "", translation: "", none: true };
  if (!route?.base || !route?.model)
    throw Error("Choose a model in Settings to translate the page.");
  const { message } = await chatCompletions(route, {
    profile: "fast",
    messages: [
      { role: "system", content: pageInstructions(target) },
      { role: "user", content: source },
    ],
    signal,
    timeoutMs: 30000,
    request,
    label: "the page translation model",
    errorFor: (status) =>
      Error("Page translation request failed (" + status + ")."),
  });
  return {
    source: page?.title || "",
    translation: cleanPage(contentOf({ choices: [{ message }] })),
  };
}

module.exports = {
  captionLanguage,
  languageName,
  instructions,
  textInstructions,
  pageInstructions,
  promptText,
  textPrompt,
  parseCaptionReply,
  parseCaptionPartial,
  translateCaption,
  translateText,
  translatePage,
};
