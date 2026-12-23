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
    "signs and unrelated text elsewhere in the video picture. Reply in exactly " +
    "this format and nothing else:\n" +
    "SOURCE: <the subtitle text exactly as shown>\n" +
    "TRANSLATION: <the translation into " +
    target +
    ">\n" +
    "If the subtitle is the same as the previous subtitle provided below, reply " +
    "exactly: SAME\n" +
    "If no subtitle is visible, reply exactly: NONE\n" +
    "Use previous subtitles only as context; never repeat or translate them " +
    "again. Keep names, numbers and technical terms accurate and consistent " +
    "across lines. If the subtitle is already in " +
    target +
    ", repeat it unchanged."
  );
}

function promptText(context, previousSource) {
  const lines = (Array.isArray(context) ? context : [])
    .slice(-3)
    .filter(
      (item) =>
        typeof item?.source === "string" &&
        typeof item?.translation === "string" &&
        item.source.trim() &&
        item.translation.trim(),
    )
    .map(
      (item) =>
        "- " +
        item.source.trim().slice(0, 200) +
        " => " +
        item.translation.trim().slice(0, 200),
    );
  const parts = [];
  if (lines.length)
    parts.push(
      "Previous subtitles for context only (do not repeat or translate them):\n" +
        lines.join("\n"),
    );
  if (previousSource)
    parts.push(
      "Previous subtitle:\n" + String(previousSource).trim().slice(0, 300),
    );
  parts.push("Read the subtitle in this screenshot and translate it.");
  return parts.join("\n\n");
}

function textInstructions(target) {
  return (
    "You translate one line of spoken video dialogue into " +
    target +
    ". " +
    "Reply in exactly this format and nothing else:\n" +
    "SOURCE: <the source line as heard>\n" +
    "TRANSLATION: <the translation into " +
    target +
    ">\n" +
    "Use previous lines only as context; translate only the new line. " +
    "Keep names, numbers and technical terms accurate and consistent across " +
    "lines. If the new line repeats the previous source line, reply exactly: " +
    "SAME\n" +
    "If there is no speech, reply exactly: NONE\n" +
    "If the new line is already in " +
    target +
    ", repeat it unchanged."
  );
}

function textPrompt(context, previousSource, text) {
  const lines = (Array.isArray(context) ? context : [])
    .slice(-3)
    .filter(
      (item) =>
        typeof item?.source === "string" &&
        typeof item?.translation === "string" &&
        item.source.trim() &&
        item.translation.trim(),
    )
    .map(
      (item) =>
        "- " +
        item.source.trim().slice(0, 200) +
        " => " +
        item.translation.trim().slice(0, 200),
    );
  const parts = [];
  if (lines.length)
    parts.push(
      "Previous lines for context only (do not repeat or translate them):\n" +
        lines.join("\n"),
    );
  if (previousSource)
    parts.push(
      "Previous line:\n" + String(previousSource).trim().slice(0, 300),
    );
  parts.push("New spoken line:\n" + clean(text));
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

// Extracts the part of a streamed reply that is already usable. Nothing is
// shown until the SOURCE line is complete and the translation has started.
function parseCaptionPartial(raw) {
  const text = String(raw || "");
  if (!text.trim()) return null;
  if (/^\s*(?:SAME|UNCHANGED|NONE|NO SUBTITLES?)\b/i.test(text)) return null;
  const labeled = parseLabeled(text);
  if (labeled.translation) return labeled;
  const delimited = parseDelimited(text);
  if (delimited.translation) return delimited;
  return null;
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
          { type: "text", text: promptText(context, previousSource) },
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
      { role: "user", content: textPrompt(context, previousSource, said) },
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
      onPartial?.(value);
    },
  });
  const reply = parseCaptionReply(contentOf({ choices: [{ message }] }));
  if (reply.same || reply.none) return reply;
  return { ...reply, source: reply.source || said };
}

module.exports = {
  captionLanguage,
  languageName,
  instructions,
  textInstructions,
  promptText,
  textPrompt,
  parseCaptionReply,
  parseCaptionPartial,
  translateCaption,
  translateText,
};
