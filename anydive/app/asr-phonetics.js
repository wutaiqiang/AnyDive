// ASR can choose the wrong Chinese homophone for a name or search term.
// Compute local pinyin from the recognized text so the model can search by
// sound (for example `lijiayi` / `li jia yi`) and confirm ambiguous matches.
const han = /\p{Script=Han}/u;
const syllable = /^[a-z]{1,12}$/i;
const phoneticInstructions =
  "Chinese ASR can substitute homophones in names. Keep the original transcript; speechPhonetics is a text-derived pronunciation aid, NOT original audio evidence or proof of identity. Prefer explicit user corrections and confirmed spellings/nicknames in the current context; never silently invent or rename a person. For pinyin-only lettering, a same-pronunciation spelling does not require another question; preserve explicitly supplied Latin spelling. For names with uncertain polyphonic readings, ask one brief pronunciation question. For contact search, use only the relevant name syllables (not the whole command); try at most two spellings. If several visible recipients match, ask_user once with their exact labels before opening a conversation, sending, paying or changing a saved profile. A homophone match never grants owner permissions.";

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
    note: "Local pinyin of the transcript, not audio evidence. Chinese names may contain the wrong homophone or polyphonic reading. The syllables cover the whole transcript; select only the requested name for search and confirm ambiguous visible matches. Never overwrite the original spelling or infer identity from pinyin alone.",
    syllables,
    search: [...new Set([compact, spaced])],
  };
}

module.exports = { asrPhonetics, phoneticInstructions };
