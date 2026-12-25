const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { randomBytes, createSecretKey } = require("node:crypto");
const { normalizeBaseUrl, normalizeQwenBase } = require("../app/gateway-url");
const routes = require("../app/pilot/routes");
const reasoning = require("../app/pilot/reasoning");
const accounts = require("../app/pilot/accounts");
const { createVault } = require("../app/mac-vault");
const { completionOptions, chatCompletions } = require("../app/model-request");
const { DeepSeekTransport } = require("../app/deepseek");

const beijing = routes.presets.qwen.base;
const workspace =
  "https://test-workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
const singapore = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1";
const route = (base = beijing, effort) =>
  routes.resolveVision({ host: "qwen", model: "qwen3.8-flash", base, effort });

test("Qwen defaults to official Beijing without rewriting existing model or region choices", () => {
  assert.equal(
    route().base,
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
  );
  assert.equal(route().model, "qwen3.8-flash");
  assert.equal(route().effort, "none");
  assert(routes.presets.qwen.models.includes("qwen3.8-flash"));
  const selected = route(workspace);
  const config = JSON.parse(JSON.stringify({ pilotVision: selected }));
  assert.deepEqual(routes.currentVision(config), selected);
  const old = routes.currentVision({
    pilotVision: { host: "qwen", model: "qwen3-vl-plus" },
  });
  assert.equal(old.base, beijing);
  assert.equal(old.model, "qwen3-vl-plus");
  assert.equal(routes.routeFor(old, "fast").model, "qwen3-vl-flash");
  assert.equal(
    routes.routeFor(
      routes.resolveVision({ host: "qwen", model: "qwen-vl-max" }),
      "fast",
    ).model,
    "qwen3-vl-flash",
  );
  assert.equal(routes.routeFor(selected, "fast"), selected);
});

test("Qwen endpoint normalization admits official regions but rejects lookalikes and gateways", () => {
  for (const base of [
    beijing,
    workspace,
    singapore,
    "https://maas.qwencloudapi.com/compatible-mode/v1",
  ]) {
    assert.equal(normalizeQwenBase(base + "/chat/completions/"), base);
    assert.equal(route(base).base, base);
  }
  for (const bad of [
    "https://third-party.example/v1",
    "https://dashscope.aliyuncs.com.evil.example/compatible-mode/v1",
    "https://test.cn-beijing.maas.aliyuncs.com.evil.example/compatible-mode/v1",
    "http://127.0.0.1:8000/v1",
    beijing + "?key=secret",
    beijing + "/other",
    "https://secret@dashscope.aliyuncs.com/compatible-mode/v1",
    "https://dashscope.aliyuncs.com:9443/compatible-mode/v1",
  ])
    assert.throws(() => route(bad), /URL|HTTPS|Qwen/);
  assert.throws(
    () =>
      routes.resolveVision({ host: "qwen", model: "Qwen/Qwen3.8-Flash-Next" }),
    /qwen3\.8-flash/,
  );
});

test("hosted Qwen3.8 uses documented effort levels, not the older thinking_budget field", () => {
  assert.deepEqual(reasoning.describe("qwen", "qwen3.8-flash").levels, [
    "low",
    "medium",
    "xhigh",
  ]);
  for (const effort of ["none", "low", "medium", "xhigh", "auto"]) {
    const fields = reasoning.fields(route(beijing, effort));
    assert.deepEqual(
      fields,
      effort === "auto"
        ? {}
        : effort === "none"
          ? { enable_thinking: false }
          : { enable_thinking: true, reasoning_effort: effort },
    );
    assert.equal(fields.thinking_budget, undefined);
  }
  assert.throws(() => route(beijing, "high"), /thinking/);
  assert.deepEqual(completionOptions(route(), "fast"), {
    enable_thinking: false,
    temperature: 0,
    max_tokens: 512,
  });
  assert.equal(completionOptions(route(), "prefill").enable_thinking, false);
});

function streamAnswer() {
  return new Response(
    [
      'data: {"choices":[{"delta":{"reasoning_content":"private reasoning"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"。"},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ].join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

test("official Qwen image requests stream answer text only through the shared request boundary", async () => {
  const partials = [];
  const image = "data:image/png;base64,AAAA";
  const result = await chatCompletions(
    { ...route(), key: "test-qwen-key" },
    {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "描述测试图" },
            { type: "image_url", image_url: { url: image } },
          ],
        },
      ],
      request: async (url, init) => {
        assert.equal(url, beijing + "/chat/completions");
        assert.equal(init.redirect, "error");
        assert.equal(init.headers.Authorization, "Bearer test-qwen-key");
        const body = JSON.parse(init.body);
        assert.equal(body.model, "qwen3.8-flash");
        assert.equal(body.enable_thinking, false);
        assert.equal(body.thinking, undefined);
        assert.equal(body.thinking_budget, undefined);
        assert.equal(body.stream, true);
        assert.equal(body.messages[0].content[1].image_url.url, image);
        return streamAnswer();
      },
      onText: (text) => partials.push(text),
    },
  );
  assert.equal(result.message.content, "你好。");
  assert.deepEqual(partials, ["你好", "你好。"]);
});

test("Pilot keeps the same official Qwen model, image input and reasoning fields", async () => {
  const seen = [];
  const image = "data:image/png;base64,AAAA";
  const wire = new DeepSeekTransport(
    "test-qwen-key",
    async (url, init) => {
      assert.equal(url, workspace + "/chat/completions");
      const body = JSON.parse(init.body);
      assert.equal(body.model, "qwen3.8-flash");
      assert.equal(body.enable_thinking, false);
      assert.equal(body.reasoning_effort, undefined);
      assert.deepEqual(body.stream_options, { include_usage: true });
      assert.equal(body.messages.at(-1).content[0].image_url.url, image);
      return streamAnswer();
    },
    false,
    null,
    route(workspace),
  );
  await wire.send(
    { instructions: "Describe only", tool_choice: "none" },
    [],
    () => [
      {
        role: "user",
        content: [{ type: "input_image", image_url: image }],
      },
    ],
    new AbortController().signal,
    {},
    null,
    null,
    { text: (text) => seen.push(text) },
  );
  assert.deepEqual(seen, ["你好", "你好。"]);
});

test("Qwen HTTP errors never switch endpoint or silently remove required desktop tools", async () => {
  let requests = 0;
  const wire = new DeepSeekTransport(
    "test-key",
    async (url, init) => {
      requests++;
      assert.equal(url, beijing + "/chat/completions");
      assert(JSON.parse(init.body).tools.length);
      return Response.json(
        { error: { message: "tools unsupported" } },
        { status: 400 },
      );
    },
    false,
    null,
    route(),
  );
  await assert.rejects(
    wire.send(
      { instructions: "Test task" },
      [],
      () => [],
      new AbortController().signal,
      {},
    ),
    /returned 400/,
  );
  assert.equal(requests, 1);
});

test("Qwen keys survive restart encrypted and stay isolated by role, provider and region", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "qwen-key-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "preferences.json");
  const master = createSecretKey(randomBytes(32));
  const storage = createVault({}, () => master);
  const target = accounts.vision(route());
  const overseas = accounts.vision(route(singapore));
  const config = { pilotVision: route(), appleSpeech: true };
  accounts.put(config, target, "test-beijing-qwen-secret", true, storage);
  accounts.put(config, overseas, "test-overseas-qwen-secret", true, storage);
  accounts.write(file, config);
  const raw = fs.readFileSync(file, "utf8");
  assert(!raw.includes("test-beijing-qwen-secret"));
  const loaded = JSON.parse(raw);
  const restarted = createVault({}, () => master);
  assert.equal(
    accounts.get(loaded, { ...target, model: "qwen3-vl-plus" }, restarted),
    "test-beijing-qwen-secret",
  );
  assert.equal(
    accounts.get(loaded, overseas, restarted),
    "test-overseas-qwen-secret",
  );
  for (const other of [
    { ...target, role: "voice" },
    { ...target, host: "compatible" },
    accounts.vision(route(workspace)),
    accounts.vision(
      routes.resolveVision({ host: "direct", model: "deepseek-flash" }),
    ),
  ])
    assert.equal(accounts.get(loaded, other, restarted), "");
  assert(!JSON.stringify(accounts.metadata(loaded)).includes("secret"));
  assert(accounts.metadata(loaded).every((row) => !row.encrypted && !row.key));
  if (process.platform !== "win32")
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  accounts.forget(loaded, accounts.id(target));
  assert.equal(accounts.get(loaded, target, restarted), "");
  assert.equal(
    accounts.get(loaded, overseas, restarted),
    "test-overseas-qwen-secret",
  );
});

test("locked Qwen storage preserves ciphertext and session-only never writes a key", () => {
  const master = createSecretKey(randomBytes(32));
  const available = createVault({}, () => master);
  const locked = createVault({}, () => {
    throw Error("Keychain locked");
  });
  const target = accounts.vision(route());
  const config = {};
  accounts.put(config, target, "test-qwen-secret", true, available);
  const before = JSON.stringify(config);
  assert.throws(
    () => accounts.put(config, target, "replacement", true, locked),
    /Keychain/,
  );
  assert.equal(JSON.stringify(config), before);
  assert.throws(() => accounts.get(config, target, locked), /unlock/);
  const sessionOnly = {};
  accounts.put(sessionOnly, target, "test-qwen-secret", false, locked);
  assert(!JSON.stringify(sessionOnly).includes("test-qwen-secret"));
  assert.equal(accounts.metadata(sessionOnly)[0].remember, false);
});

test("Qwen settings clear typed secrets and saved-key state when the official region changes", () => {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id))
      elements.set(id, { value: "", dataset: {}, options: [], hidden: false });
    return elements.get(id);
  };
  $("visionHost").value = "qwen";
  $("visionBase").value = beijing;
  $("pilotKey").value = "test-typed-secret";
  const context = {
    $,
    URL,
    normalizeBaseUrl,
    normalizeQwenBase,
    visionHost: () => $("visionHost").value,
    pilotZh: () => true,
    prefs: {
      pilotAccounts: [{ ...accounts.vision(route()), saved: true }],
      pilotVision: route(),
      pilotKeyReady: true,
      credentials: { deepseek: {} },
      pilotPresets: routes.presets,
    },
  };
  vm.runInNewContext(
    fs.readFileSync(require.resolve("../app/pilot/account-ui"), "utf8") +
      "\nglobalThis.ui = pilotAccountsUI;",
    context,
  );
  context.ui.render("vision");
  assert.equal($("visionForget").hidden, false);
  $("visionBase").value = singapore;
  context.ui.changed("vision");
  assert.equal($("pilotKey").value, "");
  assert.equal($("visionForget").hidden, true);
  assert.equal(context.ui.has("vision"), false);
  $("visionBase").value = "https://third-party.example/v1";
  assert.equal(context.ui.current("vision"), undefined);
});
