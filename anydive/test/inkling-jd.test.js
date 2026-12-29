const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeInklingBase,
  normalizeSelfHostedBase,
  normalizeBaseUrl,
} = require("../app/gateway-url");
const {
  resolveVision,
  currentVision,
  catalog,
  routeFor,
} = require("../app/pilot/routes");
const { DeepSeekTransport } = require("../app/deepseek");
const { completionOptions, chatCompletions } = require("../app/model-request");
const { decision } = require("../app/pilot/session");
const { sessionKey } = require("../app/inkling");
const accounts = require("../app/pilot/accounts");
const path =
  "/queue-00000000000000000000000000000000/api/predict/test-deployment";
const internal = "http://inference-jdaip-inner-cn-north-1.jdcloud.com" + path;
const external = "https://inference-jdaip-cn-north-1.jdcloud.com" + path;
const model = "thinkingmachines/Inkling-2-Small";
const route = (base = external) =>
  resolveVision({ host: "inkling", model, base });

test("auxiliary Inkling SSE lanes use the same strict adapter as the planner", async () => {
  const packet = (delta, finish_reason) => ({
    choices: [{ index: 0, delta, finish_reason }],
  });
  const response = (...chunks) =>
    new Response(
      chunks.map((row) => "data: " + JSON.stringify(row) + "\n\n").join("") +
        "data: [DONE]\n\n",
      {
        headers: { "Content-Type": "text/event-stream" },
      },
    );
  const text = '{"summary":"visible page"}';
  for (const profile of ["fast", "deliberate", "task"]) {
    const reply = await chatCompletions(route(), {
      profile,
      onUsage() {},
      messages: [{ role: "user", content: "Observe only" }],
      request: async () =>
        response(packet({ content: text }, "stop"), packet({}, "stop"), {
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
    });
    assert.equal(reply.message.content, text);
  }
  // Normalization never accepts truncation or content arriving after finish.
  await assert.rejects(
    chatCompletions(route(), {
      messages: [],
      onUsage() {},
      request: async () =>
        response(packet({ content: '{"summary":' }, "length")),
    }),
    /output limit/,
  );
  await assert.rejects(
    chatCompletions(route(), {
      messages: [],
      onUsage() {},
      request: async () =>
        response(
          packet({ content: text }, "stop"),
          packet({ content: "extra" }, "stop"),
        ),
    }),
    /invalid response/,
  );
});

test("JD Inkling accepts canonical deployment roots, separates public/internal and keeps generic HTTP forbidden", () => {
  for (const root of [internal, external]) {
    for (const suffix of [
      "",
      "/",
      "/v1",
      "/v1/",
      "/v1/chat/completions",
      "/chat/completions",
    ])
      assert.equal(normalizeInklingBase(root + suffix), root + "/v1");
    assert.equal(route(root).effort, "none");
    assert.equal(
      currentVision({ pilotVision: route(root) }).base,
      root + "/v1",
    );
    assert.equal(routeFor(route(root), "fast").base, root + "/v1");
  }
  assert.throws(() => normalizeBaseUrl(internal));
  assert.throws(() =>
    resolveVision({ host: "compatible", model, base: internal }),
  );
  for (const bad of [
    external.replace("https:", "http:"),
    internal.replace(".jdcloud.com", ".jdcloud.com.evil.invalid"),
    internal.replace("http://", "http://user:password@"),
    internal + "?token=secret",
    internal + "#fragment",
    internal + "/v1/v1",
    internal.replace("jdcloud.com/", "jdcloud.com:8080/"),
    internal.replace("queue-", "not-queue-"),
    "http://localhost/v1",
    "https://example.invalid/v1",
    "",
  ])
    assert.throws(() => normalizeInklingBase(bad));
});

test("named Inkling backend uses existing SSE/tool adapter and shared auxiliary request parameters", async () => {
  for (const root of [internal, external]) {
    const target = route(root);
    assert.deepEqual(completionOptions(target, "fast"), {
      reasoning_effort: "none",
      temperature: 0,
      max_tokens: 512,
    });
    assert.equal(
      completionOptions(target, "deliberate").reasoning_effort,
      "low",
    );
    const requests = [];
    const transport = new DeepSeekTransport(
      "fake-inkling-key",
      async (url, options) => {
        requests.push(JSON.parse(options.body));
        assert.equal(url, root + "/v1/chat/completions");
        assert.equal(options.headers.Authorization, "Bearer fake-inkling-key");
        assert.equal(options.redirect, "error");
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: "one",
                    type: "function",
                    function: {
                      name: "desktop",
                      arguments:
                        '{"commands":"expect \\\"Button activated\\\"\\nclick 750,500"}',
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        });
      },
      false,
      undefined,
      target,
    );
    assert(transport.inkling);
    const answer = decision(
      await transport.send(
        { instructions: "test" },
        [],
        () => [],
        new AbortController().signal,
        {},
      ),
    );
    assert.match(answer.call.input, /click 750,500/);
    assert.equal(requests[0].stream, true);
    assert.equal(requests[0].reasoning_effort, "none");
    assert.equal(requests[0].model, model);
    assert(requests[0].tools.some((t) => t.function.name === "desktop"));
    const auxiliary = await chatCompletions(
      { ...target, key: "fake-inkling-key" },
      {
        profile: "fast",
        messages: [{ role: "user", content: "one fact" }],
        request: async (url, options) => {
          assert.equal(url, root + "/v1/chat/completions");
          assert.equal(
            options.headers.Authorization,
            "Bearer fake-inkling-key",
          );
          return Response.json({ choices: [{ message: { content: "fact" } }] });
        },
      },
    );
    assert.equal(auxiliary.message.content, "fact");
  }
});

test("Inkling catalog and launch keys target only the configured route", async () => {
  const target = route(internal);
  assert.deepEqual(
    await catalog(target, "fake-key", async (url, options) => {
      assert.equal(url, internal + "/v1/models");
      assert.equal(options.redirect, "error");
      return Response.json({ data: [{ id: model }] });
    }),
    [{ id: model }],
  );
  const input = JSON.stringify({ ...target, key: "fake-key" });
  assert.equal(sessionKey(target, input), "fake-key");
  assert.equal(sessionKey(route(external), input), "");
  assert.equal(sessionKey({ ...target, host: "compatible" }, input), "");
});

test("Inkling keys encrypt, replace and delete independently by deployment and network root", () => {
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s).reverse(),
    decryptString: (b) => Buffer.from(b).reverse().toString(),
  };
  const config = {};
  const a = accounts.vision(route(internal));
  const b = accounts.vision(route(external));
  accounts.put(config, a, "fake-internal-secret", true, storage);
  accounts.put(config, b, "fake-public-secret", true, storage);
  assert(!JSON.stringify(config).includes("fake-internal-secret"));
  assert(!JSON.stringify(config).includes("fake-public-secret"));
  accounts.put(config, a, "fake-rotated", true, storage);
  assert.equal(accounts.get(config, a, storage), "fake-rotated");
  assert.equal(
    accounts.get(
      config,
      { ...a, base: a.base.replace("test-deployment", "other") },
      storage,
    ),
    "",
  );
  assert.equal(accounts.get(config, { ...a, host: "compatible" }, storage), "");
  accounts.forget(config, accounts.id(a));
  assert.equal(accounts.get(config, a, storage), "");
  assert.equal(accounts.get(config, b, storage), "fake-public-secret");
  accounts.forget(config, accounts.id(b));
  assert.equal(accounts.get(config, b, storage), "");
});

for (const [first, second] of [
  [internal, external],
  ["http://localhost:8000/v1", "https://models.example.invalid/v1"],
])
  test(`renderer restores self-hosted routes (${first.startsWith("http://localhost") ? "generic" : "legacy JD"}), isolates tokens and deletes only the selected key`, async () => {
    const vm = require("node:vm");
    const fs = require("node:fs");
    const nodes = new Map();
    const element = (id) => {
      if (!nodes.has(id))
        nodes.set(id, {
          value: "",
          dataset: {},
          options: [],
          hidden: false,
          setAttribute() {},
          replaceChildren(...items) {
            this.options = items;
          },
        });
      return nodes.get(id);
    };
    const a = { ...route(first), role: "vision", saved: true, remember: true };
    const b = { ...route(second), role: "vision", saved: true, remember: true };
    const other = {
      ...a,
      host: "compatible",
      base: "https://example.invalid/v1",
    };
    const calls = [];
    const context = vm.createContext({
      URL,
      $: element,
      pilotZh: () => true,
      visionHost: () => element("visionHost").value,
      customSpeech: () => false,
      gatewaySelected: () => false,
      normalizeInklingBase,
      normalizeSelfHostedBase,
      normalizeBaseUrl,
      Option: class {
        constructor(text, value) {
          Object.assign(this, { text, value, dataset: {} });
        }
      },
      prefs: {
        platform: "darwin",
        pilotAccounts: [a, b, other],
        pilotVision: a,
        pilotKeyReady: true,
        credentials: { deepseek: {} },
      },
      fillVision(id) {
        element("visionChoice").value = id;
      },
      fillVoice() {},
      renderPilotModels() {},
      refresh() {},
      message: (e) => e.message,
      warning: (text) => {
        throw Error(text);
      },
      anydive: {
        async invoke(name, id) {
          calls.push({ name, id });
          return {
            ...context.prefs,
            pilotAccounts: context.prefs.pilotAccounts.map((row) =>
              accounts.id(row) === id
                ? { ...row, saved: false, remember: false }
                : row,
            ),
          };
        },
      },
    });
    const ui = vm.runInContext(
      fs.readFileSync(require.resolve("../app/pilot/account-ui"), "utf8") +
        "\npilotAccountsUI",
      context,
    );
    element("visionHost").value = "inkling";
    ui.reset();
    ui.restore("vision");
    ui.render("vision");
    assert.equal(element("visionBase").value, a.base);
    assert.equal(element("visionChoice").value, model);
    assert.equal(ui.has("vision"), true);
    assert.equal(element("visionForget").hidden, false);
    assert.equal(
      element("visionSaved").options.find((o) => o.value === other.base).hidden,
      true,
    );
    element("pilotKey").value = "unsaved-placeholder";
    element("visionSaved").value = b.base;
    element("visionSaved").onchange();
    assert.equal(element("visionBase").value, b.base);
    assert.equal(element("pilotKey").value, "");
    element("visionSaved").value = other.base;
    element("visionSaved").onchange();
    assert.equal(element("visionBase").value, b.base);
    await element("visionForget").onclick();
    assert.equal(calls.length, 0, "first click asks to confirm removal");
    await element("visionForget").onclick();
    assert.deepEqual(calls, [{ name: "forgetPilotKey", id: accounts.id(b) }]);
    assert.equal(
      context.prefs.pilotAccounts.find((r) => r.base === a.base).saved,
      true,
    );
    assert.equal(element("visionForget").hidden, true);
  });
