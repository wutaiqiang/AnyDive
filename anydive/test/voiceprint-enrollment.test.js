const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../app/setup"), "utf8");

function fixture(language = "mixed") {
  const nodes = new Map(),
    calls = [],
    timers = new Map();
  let processor,
    stopped = 0,
    closed = 0;
  const context = vm.createContext({
    voiceprintCapture: null,
    voiceprintSaving: false,
    voiceprintOpening: false,
    voiceprintSession: null,
    voiceprintTarget: null,
    voiceprintGeneration: 0,
    checking: false,
    generation: 1,
    prefs: { platform: "darwin" },
    performance: { now: () => 0 },
    Int16Array,
    $: (id) => {
      if (!nodes.has(id))
        nodes.set(id, { hidden: false, value: language, scrollIntoView() {} });
      return nodes.get(id);
    },
    renderVoiceprint() {},
    showSpeakerProfiles() {},
    warning() {},
    tr: (x) => x,
    message: (e) => e.message,
    setTimeout: (fn, ms) => {
      const id = {};
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval() {},
    clearInterval() {},
    anydive: {
      invoke: async (name, value) => {
        calls.push({ name, value });
        return name === "voiceprintRecording" && !value ? 7 : {};
      },
    },
    navigator: {
      mediaDevices: {
        getUserMedia: async () => ({
          getTracks: () => [{ stop: () => stopped++ }],
        }),
      },
    },
    AudioContext: class {
      sampleRate = 16000;
      audioWorklet = { addModule: async () => {} };
      createMediaStreamSource() {
        return { connect: () => ({ connect() {} }) };
      }
      resume() {
        return Promise.resolve();
      }
      close() {
        closed++;
        return Promise.resolve();
      }
    },
    AudioWorkletNode: class {
      constructor() {
        processor = this;
        this.port = {};
      }
      disconnect() {}
    },
  });
  vm.runInContext(
    source.slice(
      source.indexOf("function voiceprintPlan("),
      source.indexOf("function renderVoiceprint("),
    ) +
      source.slice(
        source.indexOf("function stopVoiceprintCapture("),
        source.indexOf("async function resetVoiceprint("),
      ),
    context,
  );
  return {
    context,
    calls,
    timers,
    pcm: (data) => processor.port.onmessage({ data }),
    stopped: () => stopped,
    closed: () => closed,
  };
}
async function opened() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

for (const language of ["mixed", "zh", "en"]) {
  test(`real enrollment lifecycle captures the ${language} reference duration and saves once`, async () => {
    const f = fixture(language);
    const done = f.context.enrollVoiceprint();
    await opened();
    const duration = language === "mixed" ? 12000 : 8000;
    assert.equal(f.context.voiceprintCapture.remaining, duration);
    assert.equal(
      f.context.voiceprintCapture.plan.steps.length,
      language === "mixed" ? 2 : 1,
    );
    f.pcm(new Int16Array((16000 * duration) / 1000).fill(1200));
    const timer = [...f.timers.values()].find((t) => t.ms === duration);
    assert(timer);
    timer.fn();
    await done;
    const saves = f.calls.filter((c) => c.name === "voiceprintEnroll");
    assert.equal(saves.length, 1);
    assert.equal(saves[0].value.samples.length, (16000 * duration) / 1000);
    assert.equal(saves[0].value.token, 7);
    assert.equal(f.stopped(), 1);
    assert.equal(f.closed(), 1);
    assert.equal(f.context.voiceprintCapture, null);
  });
}

test("cancelling bilingual recording closes the mic, retires its token and never saves partial enrollment", async () => {
  const f = fixture();
  const done = f.context.enrollVoiceprint();
  await opened();
  f.pcm(new Int16Array(16000 * 3).fill(1200));
  f.context.stopVoiceprintCapture();
  await done;
  assert(!f.calls.some((c) => c.name === "voiceprintEnroll"));
  assert(
    f.calls.some(
      (c) =>
        c.name === "voiceprintRecording" &&
        c.value?.stop &&
        c.value.token === 7,
    ),
  );
  assert.equal(f.stopped(), 1);
  assert.equal(f.closed(), 1);
});

test("reference prompts do not bypass guest consent or relabel a guest enrollment", async () => {
  const denied = fixture();
  await denied.context.enrollVoiceprint({
    role: "guest",
    name: "Guest",
    consent: false,
  });
  assert.equal(denied.calls.length, 0);
  const f = fixture("en");
  const done = f.context.enrollVoiceprint({
    role: "guest",
    name: "Guest",
    consent: true,
  });
  await opened();
  f.pcm(new Int16Array(16000 * 8).fill(1200));
  [...f.timers.values()].find((t) => t.ms === 8000).fn();
  await done;
  const saved = f.calls.find((c) => c.name === "voiceprintEnroll").value;
  assert.equal(saved.role, "guest");
  assert.equal(saved.consent, true);
});
