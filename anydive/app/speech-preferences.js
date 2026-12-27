// Apple Speech/system voices remain the default. Explicit experimentalSpeech
// choices are separate from retired localSpeech settings and survive migration.
// Retired external-engine settings must not strand an existing installation.
// Preserve the user's input/output toggles, locale, voice, rate and online opt-in.
function nativeSpeechPreferences(config) {
  const appleSpeech =
    config.provider === "deepseek" && config.deepseekRealtime === true;
  if (
    !Object.hasOwn(config, "localSpeech") &&
    config.appleSpeech === appleSpeech
  )
    return config;
  const next = { ...config, appleSpeech };
  delete next.localSpeech;
  return next;
}

module.exports = { nativeSpeechPreferences };
