// ASR can choose the wrong Chinese homophone for a name or search term.
// Compute local pinyin from the recognized text so the model can search by
// sound (for example `lijiayi` / `li jia yi`) and confirm ambiguous matches.
const han = /\p{Script=Han}/u;
const syllable = /^[a-z]{1,12}$/i;

function asrPhonetics(text, romanize) {
  if (
    typeof text !== "string" ||
    !han.test(text) ||
    typeof romanize !== "function"
  )
    return null;
  let raw;
  try {
    raw = romanize(text);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const syllables = raw
    .filter((part) => typeof part === "string" && syllable.test(part))
    .map((part) => part.toLowerCase())
    .slice(0, 40);
  if (!syllables.length) return null;
  const compact = syllables.join("");
  const spaced = syllables.join(" ");
  return {
    note: "Local pinyin of the ASR transcript. Chinese names may contain the wrong homophone. Search using these syllables, including compact pinyin, and confirm if several visible matches remain.",
    syllables,
    search: [...new Set([compact, spaced])],
  };
}

module.exports = { asrPhonetics };
