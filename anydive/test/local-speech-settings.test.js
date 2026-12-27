const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function fixture() {
  const source = fs.readFileSync(require.resolve("../app/setup.js"), "utf8");
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        value: "",
        hidden: false,
        textContent: "",
        dataset: {},
        options: [{}, {}, {}],
        addEventListener() {},
      });
    return elements.get(id);
  };
  $("voiceHost").value = "local";
  $("ttsEngine").value = "kokoro";
  const pending = [];
  const context = vm.createContext({
    $,
    pilotZh: () => true,
    macPilot: () => true,
    localAsr: () => $("voiceHost").value === "local",
    localSpeechSelection: () => ({
      asr: $("voiceHost").value,
      tts: $("ttsEngine").value,
      python: $("localSpeechPython").value,
    }),
    tr: (value) => value,
    message: (error) => error.message,
    anydive: {
      invoke(name, prefs) {
        const work = Promise.withResolvers();
        pending.push({ name, prefs, ...work });
        return work.promise;
      },
    },
  });
  vm.runInContext(
    source.slice(
      source.indexOf("function renderLocalSpeech()"),
      source.indexOf('$("ttsEngine").onchange ='),
    ),
    context,
  );
  $("voiceHost").onchange = () => context.renderLocalSpeech();
  return { $, pending, context };
}

test("installation check is read-only and does not equate files with a healthy engine", async () => {
  const { $, pending, context } = fixture();
  const checking = context.refreshLocalSpeechStatus();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].name, "localSpeechStatus");
  pending[0].resolve({
    python: "ready",
    asr: { present: true, missing: [] },
    tts: { present: true, missing: [] },
  });
  await checking;
  assert.match($("localSpeechStatus").textContent, /文件存在不代表运行时可用/);
  assert.equal($("localSpeechStatus").dataset.error, "");
});

test("late success and failure cannot overwrite installation status for a new selection", async () => {
  for (const failed of [false, true]) {
    const { $, pending, context } = fixture();
    const old = context.refreshLocalSpeechStatus();
    $("localSpeechPython").value = "/new/python";
    const next = context.refreshLocalSpeechStatus();
    pending[1].resolve({ python: "missing" });
    await next;
    const expected = $("localSpeechStatus").textContent;
    if (failed) pending[0].reject(Error("stale error"));
    else pending[0].resolve({ python: "ready" });
    await old;
    assert.equal($("localSpeechStatus").textContent, expected);
    assert.match(expected, /未找到 Python/);
  }
});

test("explicit system fallback changes selection only; late check cannot revive hidden local status", async () => {
  const { $, pending, context } = fixture();
  const old = context.refreshLocalSpeechStatus();
  $("localSpeechFallback").onclick();
  assert.equal($("voiceHost").value, "apple");
  assert.equal($("ttsEngine").value, "system");
  assert.equal($("localSpeechFields").hidden, true);
  assert.match($("voiceResult").textContent, /请保存/);
  const expected = $("localSpeechStatus").textContent;
  pending[0].reject(Error("late error"));
  await old;
  assert.equal($("localSpeechStatus").textContent, expected);
  assert.deepEqual(
    pending.map((call) => call.name),
    ["localSpeechStatus"],
  );
});

test("installation failures are marked and the next check clears the stale error", async () => {
  const { $, pending, context } = fixture();
  const first = context.refreshLocalSpeechStatus();
  pending[0].reject(Error("installation error"));
  await first;
  assert.equal($("localSpeechStatus").dataset.error, "true");
  const next = context.refreshLocalSpeechStatus();
  assert.equal($("localSpeechStatus").dataset.error, "");
  pending[1].resolve({ python: "ready" });
  await next;
  assert.equal($("localSpeechStatus").dataset.error, "");
});

test("switching comparison engines preserves per-engine model paths and voices", () => {
  const source = fs.readFileSync(require.resolve("../app/setup.js"), "utf8");
  const fields = new Map();
  const $ = (id) => {
    if (!fields.has(id))
      fields.set(id, {
        value: "",
        hidden: false,
        replaceChildren(option) {
          this.value = option.value;
        },
      });
    return fields.get(id);
  };
  const draft = {
    asr: "sherpa",
    tts: "kokoro",
    asrModels: { sensevoice: "/sensevoice" },
    ttsModels: { melo: "/melo" },
    voices: { melo: "zf_melo" },
  };
  const ctx = vm.createContext({
    $,
    localSpeechDraft: draft,
    Option: class {
      constructor(_label, value) {
        this.value = value;
      }
    },
  });
  vm.runInContext(
    source.slice(
      source.indexOf("function switchLocalSpeechModel("),
      source.indexOf("const appleSpeech ="),
    ),
    ctx,
  );
  $("localAsrModel").value = "/paraformer";
  $("localAsrEngine").value = "sensevoice";
  ctx.switchLocalSpeechModel("asr");
  assert.equal($("localAsrModel").value, "/sensevoice");
  assert.equal(draft.asrModels.sherpa, "/paraformer");
  $("localTtsModel").value = "/kokoro";
  $("localTtsVoice").value = "zf_017";
  $("ttsEngine").value = "melo";
  ctx.switchLocalSpeechModel("tts");
  assert.equal($("localTtsModel").value, "/melo");
  assert.equal($("localTtsVoice").value, "zf_melo");
  $("ttsEngine").value = "kokoro";
  ctx.switchLocalSpeechModel("tts");
  assert.equal($("localTtsModel").value, "/kokoro");
  assert.equal($("localTtsVoice").value, "zf_017");
  assert.equal($("localSpeechCommand").hidden, true);
});
