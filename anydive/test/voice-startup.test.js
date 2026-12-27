const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const main = require.resolve("../app/main");
const source = fs.readFileSync(main, "utf8");

test("only a healthy idle VAD can return to the warm cache; failures and in-flight scores retire it", async () => {
  const code = source.slice(
    source.indexOf("function vadLease("),
    source.indexOf("async function warmVad("),
  );
  for (const mode of ["healthy", "timeout", "inflight", "failed", "closed"]) {
    let closed = 0,
      resets = 0;
    const ctx = vm.createContext({ cachedVad: null, voiceDisposed: false });
    vm.runInContext(code, ctx);
    const vad = {
      reset: () => resets++,
      close: async () => closed++,
      pending: new Map(mode === "inflight" ? [[1, {}]] : []),
      failed: mode === "failed",
      closed: mode === "closed",
    };
    const lease = ctx.vadLease(vad, true);
    await lease.close(mode === "timeout");
    await lease.close();
    if (mode === "healthy") {
      assert.equal(ctx.cachedVad, vad);
      assert.equal(closed, 0);
      assert.equal(resets, 1);
    } else {
      assert.equal(ctx.cachedVad, null);
      assert.equal(closed, 1);
      assert.equal(resets, 0);
    }
  }
});

test("native recognizer cache follows locale/online consent, never retired engine paths", () => {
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
  assert.notEqual(context.speechKey("en-US", true), first);
  context.config.experimentalSpeech.tts = "cosyvoice";
  assert.notEqual(context.speechKey("zh-CN", false), first);
  context.config.experimentalSpeech.asrModel = "/local/b";
  assert.equal(context.speechKey("auto", false), first);
  context.config.experimentalSpeech.asrModel = "/local/a";
  context.config.experimentalSpeech.asr = "qwen3-asr";
  const qwen = context.speechKey("auto", false);
  assert.equal(
    qwen,
    first,
    "retired engine settings cannot alter the native worker",
  );
  assert.notEqual(qwen, context.speechKey("en-US", true));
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

test("a fallback snapshot never changes voice/text presentation preference; actual hiding is a short lease", () => {
  const { Visibility } = require("../app/visibility");
  const code = source.slice(
    source.indexOf("    const park = visibility.park.bind"),
    source.indexOf(
      '    bar.on("blur",',
      source.indexOf("    const park = visibility.park.bind"),
    ),
  );
  for (const voice of [true, false]) {
    for (const immersive of [true, false]) {
      let visible = true,
        hides = 0,
        shows = 0,
        auto = 0;
      const win = {
        isDestroyed: () => false,
        isVisible: () => visible,
        isFocused: () => false,
        hide: () => {
          visible = false;
          hides++;
        },
        showInactive: () => {
          visible = true;
          shows++;
        },
      };
      const changes = [],
        visibility = new Visibility(
          win,
          () => false,
          (...args) => changes.push(args),
        );
      const presentation = {
        immersive,
        pinned: false,
        finishInput() {},
        autoImmerse() {
          auto++;
          this.immersive = true;
          return true;
        },
      };
      vm.runInNewContext(code, {
        visibility,
        presentation,
        mac: true,
        voice,
        callMode: false,
        showingSettings: false,
        questions: {},
        bar: win,
        barFocused: () => false,
      });
      const first = visibility.holdSnapshot(),
        second = visibility.holdSnapshot();
      assert.equal(visible, false);
      assert.equal(auto, 0);
      assert.equal(presentation.immersive, immersive);
      assert.equal(first(), false);
      visibility.restore();
      assert.equal(visible, false);
      assert.equal(second(), true);
      visibility.restore();
      assert.equal(visible, true);
      assert.equal(hides, 1);
      assert.equal(shows, 1);
      assert.equal(changes[0][1].reason, "snapshot");
    }
  }
});

test("a presentation callback that only collapses cannot masquerade as a hidden screenshot lease", () => {
  const { Visibility } = require("../app/visibility");
  const v = new Visibility({});
  v.park = () => true;
  assert.equal(v.holdSnapshot(), null);
  assert.equal(v.snapshotHold, undefined);
});
