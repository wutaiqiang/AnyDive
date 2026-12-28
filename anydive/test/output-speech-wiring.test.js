const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { SpeechTurn } = require("../app/speech-turn");
const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
function fixture(spoken) {
  const playback = Promise.withResolvers(),
    events = [],
    client = {};
  const captions = Object.fromEntries(
    ["push", "expectSpeech", "finish", "cancel", "speechEnded", "progress"].map(
      (name) => [name, (...args) => events.push({ name, args })],
    ),
  );
  const speechTurn = new SpeechTurn(
    { say: () => playback.promise, stop: () => {} },
    { stop() {} },
    () => {},
  );
  const context = vm.createContext({
    client,
    live: client,
    DOMException,
    mac: true,
    speechTurn,
    config: { speakReplies: spoken, language: "zh" },
    replyGeneration: 0,
    replySpeaking: false,
    status: (text) => events.push({ name: "status", text }),
    captionStream: () => captions,
    cancelReplyStream() {},
    clearCaptionSpeech() {},
    diagnosticError() {},
  });
  const start = source.indexOf("    async deliverPassage("),
    end = source.indexOf("    error: (message", start);
  vm.runInContext(
    "globalThis.callbacks = {" + source.slice(start, end) + "};",
    context,
  );
  return { context, events, playback, speechTurn };
}
test("actual main output callback preserves the text channel with TTS disabled", async () => {
  const f = fixture(false);
  const result = await f.context.callbacks.deliverPassage("正文", {
    signal: new AbortController().signal,
  });
  assert.equal(result.spoken, false);
  assert(f.events.some((r) => r.name === "status" && r.text === "正文"));
  assert(f.events.some((r) => r.name === "finish"));
  assert(!f.events.some((r) => r.name === "expectSpeech"));
});
test("actual main output callback waits for playback and cannot credit an interrupted generation", async () => {
  for (const stopped of [false, true]) {
    const f = fixture(true);
    const playing = f.context.callbacks.deliverPassage("正文", {
      signal: new AbortController().signal,
    });
    assert.equal(f.context.replySpeaking, true);
    if (stopped) f.speechTurn.stop();
    f.playback.resolve();
    if (stopped) {
      await assert.rejects(playing, /interrupted/);
      assert(f.events.some((r) => r.name === "cancel"));
    } else assert.equal((await playing).spoken, true);
    assert.equal(f.context.replySpeaking, false);
  }
});
