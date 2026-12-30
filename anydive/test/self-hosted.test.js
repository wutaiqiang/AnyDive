const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { normalizeSelfHostedBase } = require("../app/gateway-url");
const {
  resolveVision,
  currentVision,
  catalog,
} = require("../app/pilot/routes");
const accounts = require("../app/pilot/accounts");
const reasoning = require("../app/pilot/reasoning");
const { DeepSeekTransport } = require("../app/deepseek");
const { decision } = require("../app/pilot/session");
const { sessionKey } = require("../app/inkling");
const { completionOptions, chatCompletions } = require("../app/model-request");

const route = (base, model = "fixture-vision") =>
  resolveVision({ host: "inkling", base, model });

test("self-hosted URL normalization accepts generic endpoints without changing explicit API paths", () => {
  for (const [input, expected] of [
    ["https://models.example.invalid", "https://models.example.invalid"],
    ["https://models.example.invalid/", "https://models.example.invalid"],
    ["http://127.0.0.1:8000", "http://127.0.0.1:8000"],
    ["http://localhost:8000/v1/", "http://localhost:8000/v1"],
    ["http://[::1]:8000/v1", "http://[::1]:8000/v1"],
    [
      "https://models.example.invalid/team/api",
      "https://models.example.invalid/team/api",
    ],
    [
      "https://models.example.invalid/team/api/chat/completions",
      "https://models.example.invalid/team/api",
    ],
    [
      "https://models.example.invalid/chat/completions",
      "https://models.example.invalid",
    ],
  ]) {
    assert.equal(normalizeSelfHostedBase(input), expected);
    assert.equal(route(input).base, expected);
    assert.equal(currentVision({ pilotVision: route(input) }).base, expected);
    assert.equal(
      new DeepSeekTransport(
        "fixture-token",
        fetch,
        false,
        undefined,
        route(input),
      ).url,
      expected + "/chat/completions",
    );
  }
  for (const input of [
    "",
    "ftp://models.example.invalid/v1",
    "http://models.example.invalid/v1",
    "http://192.168.1.2:8000/v1",
    "http://localhost.example.invalid/v1",
    "https://name:secret@models.example.invalid/v1",
    "https://models.example.invalid/v1?token=secret",
    "https://models.example.invalid/v1#secret",
    "https://models.example.invalid/chat/completions/chat/completions",
  ])
    assert.throws(() => normalizeSelfHostedBase(input));
});

test("self-hosted keeps legacy JD routes and encrypted credentials scoped to their original deployment", () => {
  const root =
    "http://inference-jdaip-inner-cn-north-1.jdcloud.com/queue-00000000000000000000000000000000/api/predict/example";
  const legacy = {
    host: "inkling",
    base: root + "/v1",
    model: "Inkling-2-Small",
    effort: "none",
  };
  const stored = accounts.vision(resolveVision(legacy));
  const other = accounts.vision(route("https://models.example.invalid/v1"));
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s).reverse(),
    decryptString: (b) => Buffer.from(b).reverse().toString(),
  };
  const config = { pilotVision: legacy };
  accounts.put(config, stored, "fixture-legacy-token", true, storage);
  accounts.put(config, other, "fixture-custom-token", true, storage);
  assert.equal(normalizeSelfHostedBase(root), legacy.base);
  assert.equal(
    accounts.get(config, accounts.vision(currentVision(config)), storage),
    "fixture-legacy-token",
  );
  assert.equal(currentVision(config).name, "Self-hosted · OpenAI-compatible");
  assert.equal(
    accounts.get(config, { ...other, base: other.base + "/other" }, storage),
    "",
  );
  assert(!JSON.stringify(config).includes("fixture-custom-token"));
  accounts.forget(config, accounts.id(other));
  assert.equal(accounts.get(config, other, storage), "");
  assert.equal(accounts.get(config, stored, storage), "fixture-legacy-token");
  for (const input of [
    root.replace(".jdcloud.com", ".jdcloud.com.evil.invalid"),
    root.replace("queue-", "not-queue-"),
    root + "/v1/v1",
  ])
    assert.throws(() => normalizeSelfHostedBase(input));
});

test("non-Inkling deployments use generic model options, not the Inkling protocol", () => {
  const target = route("https://models.example.invalid/v1");
  assert.equal(target.effort, "auto");
  assert.deepEqual(reasoning.fields(target), {});
  assert.equal(
    reasoning.describe(target.host, "qwen3-vl-local").format,
    "qwen",
  );
  assert.equal(
    new DeepSeekTransport("fixture-token", fetch, false, undefined, target)
      .inkling,
    undefined,
  );
  const ink = route("http://localhost:8000/v1", "Inkling-2-Small");
  assert.equal(
    sessionKey(ink, JSON.stringify({ ...ink, key: "fixture-token" })),
    "fixture-token",
  );
  assert.equal(
    sessionKey(
      { ...ink, base: "http://localhost:8001/v1" },
      JSON.stringify({ ...ink, key: "fixture-token" }),
    ),
    "",
  );
});

test("JD deployed DeepSeek uses template reasoning across task, eye, slow and prefill lanes", async (t) => {
  const diagnostics = require("../app/runtime-diagnostics");
  const events = [];
  diagnostics.configure((event, fields) => events.push({ event, ...fields }));
  t.after(() => diagnostics.configure());
  for (const origin of [
    "https://inference-jdaip-cn-north-1.jdcloud.com",
    "http://inference-jdaip-inner-cn-north-1.jdcloud.com",
  ]) {
    const target = Object.freeze(
      route(
        origin +
          "/queue-00000000000000000000000000000000/api/predict/test-model/v1",
        "deepseek-v4.1-flash-1214-dev",
      ),
    );
    for (const [profile, enabled, limit] of [
      ["task", false, 2048],
      ["fast", false, 512],
      ["prefill", false, 1],
      ["deliberate", true, 4096],
    ]) {
      const options = completionOptions(target, profile);
      assert.deepEqual(options.chat_template_kwargs, {
        enable_thinking: enabled,
        ...(enabled && { reasoning_effort: "low" }),
      });
      assert.equal(options.thinking, undefined);
      assert.equal(options.max_tokens, limit, "no output-budget inflation");
    }
    assert.deepEqual(reasoning.fields({ ...target, effort: "high" }), {
      chat_template_kwargs: { enable_thinking: true, reasoning_effort: "high" },
    });
    assert.deepEqual(reasoning.fields({ ...target, effort: "auto" }), {});

    const requests = [];
    const request = async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      assert.equal(url, target.base + "/chat/completions");
      assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
      assert.equal(body.thinking, undefined);
      if (body.tools)
        return Response.json({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "read-only-fixture",
                    type: "function",
                    function: {
                      name: "desktop",
                      arguments: '{"commands":"observe 0"}',
                    },
                  },
                ],
              },
            },
          ],
        });
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: '{"summary":"red square"}',
            },
          },
        ],
      });
    };
    const transport = new DeepSeekTransport(
      "fixture",
      request,
      false,
      undefined,
      target,
    );
    const answer = decision(
      await transport.send(
        { instructions: "Return one read-only observation." },
        [],
        () => [],
        new AbortController().signal,
        {},
      ),
    );
    assert.equal(answer.call.input, "observe 0");
    const eye = await chatCompletions(target, {
      profile: "fast",
      messages: [{ role: "user", content: "Observe only" }],
      request,
    });
    assert.equal(JSON.parse(eye.message.content).summary, "red square");
    const warmup = { messages: [], tools: [] };
    transport.configurePrefill(warmup, {});
    assert.deepEqual(warmup.chat_template_kwargs, { enable_thinking: false });
    assert.equal(warmup.max_tokens, 1);
    assert.equal(requests.length, 2);
    assert.equal(target.effort, "none");
  }
  const starts = events.filter(
    (r) => r.event === "model-request" && r.state === "started",
  );
  assert.equal(starts.length, 4);
  assert(
    starts.every((r) => r.thinking === false),
    "diagnostics read the actual template option",
  );
});

test("JD template adaptation never changes official DeepSeek or unrelated gateways/models", () => {
  const origin = "https://inference-jdaip-cn-north-1.jdcloud.com";
  const suffix =
    "/queue-00000000000000000000000000000000/api/predict/test-model/v1";
  for (const base of [
    "https://api.deepseek.com/v1",
    "https://models.example.invalid/v1",
    origin.replace(".com", ".com.evil.invalid") + suffix,
    origin + "/v1",
    origin + suffix + "?token=fixture",
  ]) {
    assert.deepEqual(
      reasoning.fields({
        host: "compatible",
        base,
        model: "deepseek-v4.1-flash-1214-dev",
        effort: "none",
      }),
      { thinking: { type: "disabled" } },
    );
  }
  assert.deepEqual(
    reasoning.fields({
      host: "inkling",
      base: origin + suffix,
      model: "Inkling-2-Small",
      effort: "none",
    }),
    { reasoning_effort: "none" },
  );
});

test("self-hosted connection lists models and streams a typed desktop command through the existing transport", async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({
      path: req.url,
      token: req.headers.authorization,
      body: body ? JSON.parse(body) : null,
    });
    if (req.url === "/v1/models") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ data: [{ id: "fixture-vision" }] }));
    }
    if (req.url !== "/v1/chat/completions") {
      res.statusCode = 404;
      return res.end();
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.write(
      "data: " +
        JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "fixture-call",
                    type: "function",
                    function: {
                      name: "desktop",
                      arguments: '{"commands":"observe 0"}',
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const target = route(`http://127.0.0.1:${server.address().port}/v1`);
  assert.deepEqual(await catalog(target, "fixture-token"), [
    { id: "fixture-vision" },
  ]);
  const transport = new DeepSeekTransport(
    "fixture-token",
    fetch,
    false,
    undefined,
    target,
  );
  const result = decision(
    await transport.send(
      { instructions: "Return one desktop command." },
      [],
      () => [],
      new AbortController().signal,
      {},
    ),
  );
  assert.equal(result.call.input, "observe 0");
  assert.deepEqual(
    requests.map((r) => r.path),
    ["/v1/models", "/v1/chat/completions"],
  );
  assert(requests.every((r) => r.token === "Bearer fixture-token"));
  assert.equal(requests[1].body.model, "fixture-vision");
  assert.equal(requests[1].body.stream, true);
  assert(
    requests[1].body.tools.some((tool) => tool.function.name === "desktop"),
  );
});
