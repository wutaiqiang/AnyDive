// Restore native ASR/TTS without starting a retired experiment or deleting files.
// Retired external-engine settings must not strand an existing installation.
// Preserve the user's input/output toggles, locale, voice, rate and online opt-in.
function nativeSpeechPreferences(config) {
  const appleSpeech =
    config.provider === "deepseek" && config.deepseekRealtime === true;
  if (
    !Object.hasOwn(config, "localSpeech") &&
    (!config.experimentalSpeech ||
      (config.experimentalSpeech.asr === "apple" &&
        config.experimentalSpeech.tts === "system" &&
        Object.keys(config.experimentalSpeech).length === 2)) &&
    config.appleSpeech === appleSpeech
  )
    return config;
  const next = { ...config, appleSpeech };
  delete next.localSpeech;
  if (Object.hasOwn(config, "experimentalSpeech"))
    next.experimentalSpeech = { asr: "apple", tts: "system" };
  return next;
}

module.exports = { nativeSpeechPreferences };
