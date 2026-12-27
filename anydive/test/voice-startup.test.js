const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const main = require.resolve("../app/main");
const source = fs.readFileSync(main, "utf8");

test("recognizer cache identity ignores irrelevant TTS/Apple flags for FunASR, but changes with ASR model", () => {
  const code = source.slice(
    source.indexOf("function speechKey("),
    source.indexOf("function recycleSpeech("),
  );
  const context = vm.createContext({
    config: {
      experimentalSpeech: {
        asr: "funasr",
        asrModel: "/local/a",
        asrPython: "/env/python",
      },
    },
    require: createRequire(main),
  });
  vm.runInContext(code, context);
  const first = context.speechKey("auto", false);
  assert.equal(context.speechKey("en-US", true), first);
  context.config.experimentalSpeech.tts = "cosyvoice";
  assert.equal(context.speechKey("zh-CN", false), first);
  context.config.experimentalSpeech.asrModel = "/local/b";
  assert.notEqual(context.speechKey("auto", false), first);
  context.config.experimentalSpeech.asr = "apple";
  assert.notEqual(
    context.speechKey("auto", true),
    context.speechKey("auto", false),
  );
});

test("renderer voice entrance is single-flight; cancelled older startup cannot close a new microphone", async () => {
  const bar = fs.readFileSync(require.resolve("../app/bar"), "utf8");
  const code = bar.slice(
    bar.indexOf("let voiceStartPending ="),
    bar.indexOf("async function captureVoice("),
  );
  let created = 0,
    stopped = 0;
  const pending = [];
  const context = vm.createContext({
    version: 1,
    voiceCaptureGeneration: 0,
    voice: false,
    stream: null,
    anydive: {
      invoke: () => {
        stopped++;
      },
    },
    stopVoiceCapture: () => {
      stopped++;
    },
    captureVoice: () => {
      created++;
      context.voiceCaptureGeneration++;
      const r = Promise.withResolvers();
      pending.push(r);
      return r.promise;
    },
  });
  vm.runInContext(code, context);
  const a = context.startVoice(),
    b = context.startVoice();
  assert.equal(a, b);
  assert.equal(created, 1);
  context.voiceCaptureGeneration++; // explicit microphone stop
  const newer = context.startVoice();
  assert.equal(created, 2);
  pending[0].reject(Error("old permission/startup failed"));
  await a;
  assert.equal(stopped, 0);
  pending[1].resolve();
  await newer;
});
