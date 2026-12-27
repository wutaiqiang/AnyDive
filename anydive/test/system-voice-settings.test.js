const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../app/setup.js"), "utf8");
const snippet = source.slice(
  source.indexOf("let systemVoicesGeneration"),
  source.indexOf("function renderLocalSpeech"),
);
function fixture(voices, saved) {
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        value: id === "ttsEngine" ? "system" : "",
        dataset: {},
        options: [],
        replaceChildren(...items) {
          this.options = items;
        },
        add(v) {
          this.options.push(v);
        },
      });
    return nodes.get(id);
  };
  const context = vm.createContext({
    $: node,
    prefs: { platform: "darwin", speechVoice: saved },
    uiLanguage: "zh-CN",
    anydive: { invoke: async () => voices },
    Option: class {
      constructor(text, value) {
        this.text = text;
        this.value = value;
      }
    },
  });
  vm.runInContext(snippet, context);
  return { node, load: () => context.loadSystemVoices() };
}
test("settings stores stable native IDs, migrates legacy names and explains unexposed Siri voices", async () => {
  const voices = [
    { name: "Siri voice", identifier: "native.one", locale: "zh-CN" },
    { name: "Siri voice", identifier: "native.two", locale: "zh-CN" },
    {
      name: "Tingting (Enhanced)",
      cliName: "Tingting (Enhanced)",
      identifier: "native.tingting",
      locale: "zh-CN",
    },
    { name: "CLI only", locale: "en-US" },
  ];
  const f = fixture(voices, "native.two");
  await f.load();
  assert.equal(f.node("speechVoice").value, "native.two");
  assert(
    f
      .node("speechVoice")
      .options.find((v) => v.value === "native.two")
      .text.includes("native.two"),
  );
  assert.match(f.node("systemVoiceHint").textContent, /Siri.*不一定/);
  const legacy = fixture(voices, "Tingting (Enhanced)");
  await legacy.load();
  assert.equal(legacy.node("speechVoice").value, "native.tingting");
  const missing = fixture(voices, "removed.voice");
  await missing.load();
  assert.equal(missing.node("speechVoice").value, "removed.voice");
  assert.match(missing.node("speechVoice").options.at(-1).text, /未安装/);
  const cli = fixture(voices, "CLI only");
  await cli.load();
  assert.equal(cli.node("speechVoice").value, "CLI only");
});
