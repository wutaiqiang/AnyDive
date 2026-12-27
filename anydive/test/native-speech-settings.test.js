const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { nativeSpeechPreferences } = require("../app/speech-preferences");

test("retired speech choices migrate without enabling input, output or cloud access", () => {
  for (const input of [false, true])
    for (const output of [false, true])
      for (const tts of ["kokoro", "melo"]) {
        const old = {
          provider: "deepseek",
          deepseekRealtime: input,
          speakReplies: output,
          appleOnline: false,
          speechRate: 1.25,
          speechVoice: "Samantha",
          appleLocale: "zh-CN",
          localSpeech: { asr: "sensevoice", tts },
          pilotAccounts: [{ role: "vision", encrypted: "unchanged" }],
        };
        const next = nativeSpeechPreferences(old);
        assert.equal(next.appleSpeech, input);
        assert.equal(next.deepseekRealtime, input);
        assert.equal(next.speakReplies, output);
        assert.equal(next.appleOnline, false);
        assert.equal(next.speechRate, 1.25);
        assert.equal(next.speechVoice, "Samantha");
        assert.equal(next.appleLocale, "zh-CN");
        assert.equal(next.pilotAccounts, old.pilotAccounts);
        assert.equal(next.localSpeech, undefined);
        assert.equal(old.localSpeech.tts, tts, "migration is immutable");
        assert.equal(nativeSpeechPreferences(next), next, "idempotent");
      }
});

test("retired engines have no active settings or runtime constructors", () => {
  const pkg = require("../package.json");
  assert.doesNotMatch(
    JSON.stringify(pkg.build.extraResources),
    /local-speech|kokoro/i,
  );
  for (const file of ["main.js", "preload.js", "setup.js", "bar.html"]) {
    const source = fs.readFileSync(require.resolve("../app/" + file), "utf8");
    assert.doesNotMatch(
      source,
      /LocalSpeech|localSpeechVoices|localSpeechStatus|localSpeechInstall|kokoro|MeloTTS|SenseVoice/,
    );
  }
  assert(pkg.build.asarUnpack.includes("app/speech-worker.py"));
  const main = fs.readFileSync(require.resolve("../app/main"), "utf8");
  assert.doesNotMatch(
    main,
    /new .*LocalASRSpeech|new .*CosyVoice|speechInstallation\(\)\.start/,
  );
  const html = fs.readFileSync(require.resolve("../app/bar.html"), "utf8");
  assert.doesNotMatch(html, /id="experimental(?:Asr|Tts|QwenAsr)Install"/);
  assert.match(html, /id="experimentalSpeechUninstall"/);
  assert.equal(
    fs.existsSync(
      require("node:path").join(__dirname, "../app/local-speech-worker.py"),
    ),
    false,
  );
});

test("native preference migration retires experiments without retaining paths or deleting external files", () => {
  const prefs = { asr: "funasr", tts: "cosyvoice", asrModel: "/local/asr" };
  const next = nativeSpeechPreferences({
    provider: "deepseek",
    deepseekRealtime: true,
    experimentalSpeech: prefs,
    localSpeech: { asr: "sensevoice" },
  });
  assert.deepEqual(next.experimentalSpeech, { asr: "apple", tts: "system" });
  assert.equal(prefs.asrModel, "/local/asr");
  assert.equal(next.localSpeech, undefined);
});
