const { test } = require("node:test");
const assert = require("node:assert/strict");
const { query, DeepSeek } = require("../app/deepseek");
const {
  saveConfig,
  readKey,
  safeReadKey,
  credentials,
} = require("../app/providers");
const response = ({
  steps,
  targets = steps.filter((s) => s.action === "open").map((s) => s.text),
}) =>
  Response.json({
    choices: [{ message: { content: JSON.stringify({ targets, steps }) } }],
  });
const { Catalog, installed } = require("../app/applications");
const { randomUUID } = require("node:crypto");
const name = randomUUID(),
  another = randomUUID();
installed.names = new Catalog(
  [name, another].map((path) => ({ names: [path], path })),
).names;
const ask = (steps) =>
  query("test", "x", new AbortController().signal, async () =>
    response({ steps }),
  );
test("text-only DeepSeek knows screen_ink without any keyword routing or screen capture", async () => {
  const drawings = [];
  const client = new DeepSeek(
    "fixture",
    {
      arm() {},
      status() {},
      act: assert.fail,
      done() {},
      screenInkToken: () => 7,
      screenInkState: () => ({ revision: 2, drawing: false, pieces: [] }),
      screenInk: (value, signal, token) => {
        assert.equal(token, 7);
        assert.equal(signal.aborted, false);
        drawings.push(value);
      },
    },
    async (_, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.tools[0].function.name, "screen_ink");
      assert.match(body.messages[0].content, /general drawing skill/);
      assert.equal(body.response_format, undefined);
      assert.equal(
        JSON.parse(body.messages[1].content).screenDrawingState.revision,
        2,
      );
      return Response.json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "ink",
                  type: "function",
                  function: {
                    name: "screen_ink",
                    arguments: JSON.stringify({
                      requests: [
                        { action: "art", kind: "letters", text: "前程似锦" },
                      ],
                    }),
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      });
    },
  );
  await client.ask("用手写的方式把这四个字留在桌面：前程似锦");
  assert.equal(drawings.length, 1);
  assert.equal(drawings[0].text, "前程似锦");
  client.close();
});
test(
  "text planning uses only the requested text and generic schema; preserves order and file references",
  { skip: process.platform === "win32" },
  async () => {
    const steps = [
      { action: "create_text", text: "新内容" },
      ...[another, name].map((text) => ({
        action: "open",
        text,
        document: true,
      })),
    ];
    const events = [];
    const client = new DeepSeek(
      "test",
      {
        arm() {},
        status() {},
        act: async (batch) => {
          events.push(batch);
          return "preview";
        },
        done: (value) => events.push(value),
      },
      async (url, options) => {
        assert.equal(url, "https://api.deepseek.com/chat/completions");
        const body = JSON.parse(options.body);
        assert.equal(body.messages[1].content, "request");
        assert.equal(body.model, "deepseek-flash");
        assert.equal(body.stream, true);
        assert.equal(body.response_format.type, "json_object");
        assert(!options.body.includes(name));
        return response({ steps });
      },
    );
    await client.ask("request");
    assert.deepEqual(events[0], steps);
    assert.match(events[1], /preview.*Response headers/s);
    client.close();
    assert.equal(client.key, null);
  },
);
test("invalid later steps block the entire batch, including paths and coordinates", async () => {
  for (const step of [
    { action: "open", text: "/tmp" },
    { action: "open", text: name, document: true },
    { action: "open", text: another, path: "a" },
    { action: "open", text: randomUUID() },
    { action: "click", x: 500, y: 500 },
    { action: "click" },
    { action: "record", seconds: 3 },
    { action: "create_text", text: "" },
    { action: "constructor" },
  ]) {
    await assert.rejects(ask([{ action: "open", text: name }, step]));
  }
  await assert.rejects(
    query(
      "test",
      "x",
      new AbortController().signal,
      async () => new Response("secret", { status: 401 }),
    ),
    { message: "DeepSeek HTTP 401" },
  );
});
test("interrupted responses never execute", async () => {
  const client = new DeepSeek(
    "test",
    { arm() {}, status() {}, cancel() {}, act: assert.fail, done: assert.fail },
    async () => response({ steps: [{ action: "open", text: name }] }),
  );
  const pending = client.ask("request");
  client.interrupt();
  await assert.rejects(pending, { name: "AbortError" });
});
test("named controls can be composed with keyboard and scroll steps", async () => {
  const steps = [
    { action: "click", text: randomUUID() },
    { action: "type", text: "hello" },
    { action: "press", text: "tab" },
    { action: "scroll", dy: 100 },
  ];
  assert.deepEqual((await ask(steps)).steps, steps);
});
test("DeepSeek configuration disables auto listening and stores the key encrypted", () => {
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "keychain",
    encryptString: (value) => Buffer.from("sealed:" + value),
    decryptString: (value) => value.toString().slice("sealed:".length),
  };
  const config = saveConfig(
    {},
    {
      provider: "deepseek",
      model: "deepseek-flash",
      baseUrl: "https://api.deepseek.com",
      preferences: "",
      key: "dummy-key",
      shareControls: true,
      autoListen: true,
    },
    storage,
    {},
  );
  assert.equal(config.shareControls, false);
  assert.equal(config.autoListen, false);
  assert.equal(config.deepseekBaseUrl, "https://api.deepseek.com");
  assert(!JSON.stringify(config).includes("dummy-key"));
  assert.equal(readKey("deepseek", config, storage, {}), "dummy-key");
});

test("A malformed encrypted DeepSeek key is unavailable without breaking settings reads", () => {
  const storage = {
    decryptString() {
      throw Error("key store unavailable");
    },
  };
  const config = {
    deepseekBaseUrl: "https://api.deepseek.com",
    deepseekSecret: "not-valid-ciphertext",
  };
  assert.throws(() => readKey("deepseek", config, storage, {}));
  assert.equal(safeReadKey("deepseek", config, storage, {}), "");
  assert.equal(
    safeReadKey("deepseek", config, storage, {
      DEEPSEEK_API_KEY: "environment-key",
    }),
    "environment-key",
  );
  assert.equal(credentials(config, {}).deepseek.saved, true);
});

test("An environment-only DeepSeek credential stays distinct from a saved key", () => {
  const state = credentials(
    {},
    { DEEPSEEK_API_KEY: "environment-key" },
  ).deepseek;
  assert.equal(state.saved, false);
  assert.equal(state.env, "DEEPSEEK_API_KEY");
});

test("DeepSeek API URL changes clear its bound key and direct API env keys do not cross endpoints", () => {
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "keychain",
    encryptString: (value) => Buffer.from("sealed:" + value),
    decryptString: (value) => value.toString().slice("sealed:".length),
  };
  const first = saveConfig(
    {},
    {
      provider: "deepseek",
      model: "deepseek-flash",
      baseUrl: "https://api.deepseek.com",
      key: "first-key",
      preferences: "",
    },
    storage,
    {},
  );
  const changed = saveConfig(
    first,
    {
      provider: "deepseek",
      model: "deepseek-flash",
      baseUrl: "https://proxy.example.com/v1",
      requireKey: false,
      preferences: "",
    },
    storage,
    { DEEPSEEK_API_KEY: "official-key" },
  );
  assert.equal(changed.deepseekSecret, undefined);
  assert.equal(changed.autoListen, false);
  assert.equal(
    readKey("deepseek", changed, storage, {
      DEEPSEEK_API_KEY: "official-key",
    }),
    "",
  );
  assert.equal(
    readKey("deepseek", first, storage, {
      DEEPSEEK_API_KEY: "official-key",
    }),
    "official-key",
  );
  assert.equal(
    readKey(
      "deepseek",
      { ...first, deepseekBaseUrl: "https://proxy.example.com/v1" },
      storage,
      { DEEPSEEK_API_KEY: "official-key" },
    ),
    "",
  );
  const removed = saveConfig(
    first,
    {
      provider: "deepseek",
      model: "deepseek-flash",
      baseUrl: "https://api.deepseek.com",
      requireKey: false,
      remove: true,
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(readKey("deepseek", removed, storage, {}), "");
});
test("incomplete declared targets trigger one fresh plan before any action", async () => {
  let requests = 0;
  const steps = [name, another].map((text) => ({ action: "open", text }));
  const result = await query(
    "test",
    "x",
    new AbortController().signal,
    async () => {
      requests++;
      return response({
        targets: [name, another],
        steps: requests === 1 ? steps.slice(0, 1) : steps,
      });
    },
  );
  assert.equal(requests, 2);
  assert.equal(result.metrics.requests, 2);
  assert.deepEqual(result.steps, steps);
  requests = 0;
  await assert.rejects(
    query("test", "x", new AbortController().signal, async () => {
      requests++;
      return response({ targets: [], steps });
    }),
    /launch target/,
  );
  assert.equal(requests, 2);
});

test("vision restricts the shared desktop tool to visual actions and sends a fresh image after the action", async () => {
  const { DeepSeekVision, model } = require("../app/deepseek");
  const { tool, instructions } = require("../app/vision-desktop");
  const properties = tool.parameters.properties.steps.items.properties;
  assert(!properties.action.enum.includes("open"));
  assert(!properties.action.enum.includes("create_text"));
  assert(!properties.document);
  assert.doesNotMatch(JSON.stringify(tool), /installed application/);
  assert.doesNotMatch(instructions, /Use open/);
  const requests = [],
    actions = [],
    results = [],
    errors = [];
  const frames = [
    "data:image/jpeg;base64,Zmlyc3Q=",
    "data:image/jpeg;base64,bmV4dA==",
  ];
  const steps = [{ action: "click", x: 218, y: 681 }];
  const client = new DeepSeekVision(
    "test",
    {
      model,
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => frames[requests.length],
      act: async (batch) => {
        actions.push(batch);
        return "Observed change";
      },
      done: (result) => results.push(result),
      error: (message) => errors.push(message),
    },
    async (url, init) => {
      const request = JSON.parse(init.body);
      requests.push({ url, request });
      const message =
        requests.length === 1
          ? {
              role: "assistant",
              tool_calls: [
                {
                  id: "test-call",
                  type: "function",
                  function: {
                    name: tool.name,
                    arguments: JSON.stringify({ steps }),
                  },
                },
              ],
            }
          : { role: "assistant", content: "Verified" };
      return Response.json({ choices: [{ message }] });
    },
  );
  await client.ask("task");
  assert.deepEqual(errors, []);
  assert.deepEqual(results, ["Verified"]);
  assert.deepEqual(actions, [steps]);
  assert.equal(requests.length, 2);
  for (const [i, { url, request }] of requests.entries()) {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(request.model, "deepseek-flash");
    assert.equal(request.thinking.type, "disabled");
    assert.equal(request.messages[0].content.trim(), instructions.trim());
    assert.deepEqual(request.tools[0].function.parameters, tool.parameters);
    assert.equal(tool.parameters.properties.steps.maxItems, 8);
    assert.deepEqual(
      request.messages.flatMap((m) =>
        Array.isArray(m.content)
          ? m.content
              .filter((c) => c.type === "image_url")
              .map((c) => c.image_url.url)
          : [],
      ),
      [frames[i]],
    );
  }
  assert.equal(requests[1].request.messages.at(-2).content, "Observed change");
  client.close();
});

test("vision corrects a rejected batch once, with no catalog or partial dispatch", async () => {
  const { DeepSeekVision } = require("../app/deepseek");
  for (const bad of [
    { action: "open", text: name },
    { action: "open", text: randomUUID() },
    { action: "create_text", text: "sample" },
    { action: "click", text: "Target" },
    { action: "press", text: "cmd+" },
    { action: "type" },
  ]) {
    const calls = [],
      actions = [];
    const client = new DeepSeekVision(
      "test",
      {
        arm() {},
        status() {},
        preferences: "",
        frame: async () => "image",
        act: async (batch) => {
          actions.push(batch);
        },
        done() {},
        error: assert.fail,
      },
      async (_, init) => {
        const body = JSON.parse(init.body);
        calls.push(body);
        const steps =
          calls.length === 1
            ? [{ action: "type", text: "do not run" }, bad]
            : [{ action: "press", text: "Cmd+Space" }];
        const message =
          calls.length < 3
            ? {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call-" + calls.length,
                    type: "function",
                    function: {
                      name: "desktop",
                      arguments: JSON.stringify({ steps }),
                    },
                  },
                ],
              }
            : { role: "assistant", content: "done" };
        return Response.json({ choices: [{ message }] });
      },
    );
    await client.ask("open " + name);
    assert.equal(calls.length, 3);
    assert.match(calls[1].messages.at(-2).content, /No steps in this call ran/);
    assert.deepEqual(actions, [[{ action: "press", text: "meta+space" }]]);
    client.close();
  }
});
test("vision stops after a second bad proposal or the first execution error", async () => {
  const { DeepSeekVision } = require("../app/deepseek");
  for (const valid of [false, true]) {
    let requests = 0,
      actions = 0;
    const errors = [];
    const client = new DeepSeekVision(
      "test",
      {
        arm() {},
        status() {},
        preferences: "",
        frame: async () => "image",
        act: async () => {
          actions++;
          throw Error("execution failed");
        },
        done: assert.fail,
        error: (message) => errors.push(message),
      },
      async () => {
        const steps = [{ action: "type", text: valid ? "test" : "" }];
        const message = {
          role: "assistant",
          tool_calls: [
            {
              id: "call-" + ++requests,
              type: "function",
              function: {
                name: "desktop",
                arguments: JSON.stringify({ steps }),
              },
            },
          ],
        };
        return Response.json({ choices: [{ message }] });
      },
    );
    await client.ask("task");
    assert.equal(requests, valid ? 1 : 2);
    assert.equal(actions, valid ? 1 : 0);
    assert.deepEqual(errors, [valid ? "execution failed" : "Invalid text"]);
  }
});

test("Autonomous DeepSeek can continue past 20 rounds with a new image on every turn", async () => {
  const { DeepSeekVision } = require("../app/deepseek");
  let frames = 0,
    actions = 0;
  const done = [],
    errors = [];
  const client = new DeepSeekVision(
    "test",
    {
      autonomous: () => true,
      arm() {},
      status() {},
      preferences: "",
      frame: async () => "data:image/jpeg;base64," + ++frames,
      act() {
        actions++;
        return "Executed";
      },
      done: (t) => done.push(t),
      error: (t) => errors.push(t),
    },
    async (_, options) => {
      const payload = JSON.parse(options.body);
      assert.equal(
        payload.messages.at(-1).content.at(-1).image_url.url,
        "data:image/jpeg;base64," + frames,
      );
      const message =
        frames > 21
          ? { role: "assistant", content: "done" }
          : {
              role: "assistant",
              tool_calls: [
                {
                  type: "function",
                  id: "id" + frames,
                  function: {
                    name: "desktop",
                    arguments: JSON.stringify({ steps: [{ action: "wait" }] }),
                  },
                },
              ],
            };
      return Response.json({ choices: [{ message }] });
    },
  );
  await client.ask("continue");
  assert.deepEqual(errors, []);
  assert.deepEqual(done, ["done"]);
  assert.equal(actions, 21);
  assert.equal(frames, 22);
});

test("DeepSeek speech uses separate OpenAI credentials, never a gateway or task key", () => {
  const { deepSeekVoiceKey } = require("../app/providers");
  const storage = { decryptString: (b) => b.toString() };
  const config = {
    customBaseUrl: "https://elsewhere.invalid/v1",
    customSecret: Buffer.from("https://elsewhere.invalid/v1\nother").toString(
      "base64",
    ),
  };
  assert.equal(
    deepSeekVoiceKey(config, storage, "", { DEEPSEEK_API_KEY: "ds" }),
    "",
  );
  assert.equal(
    deepSeekVoiceKey(config, storage, "", { OPENAI_API_KEY: "voice" }),
    "voice",
  );
  assert.equal(
    deepSeekVoiceKey(config, storage, "new", { OPENAI_API_KEY: "voice" }),
    "new",
  );
  config.customBaseUrl = "https://api.openai.com/v1";
  assert.equal(deepSeekVoiceKey(config, storage, "", {}), "");
  config.customSecret = Buffer.from(
    config.customBaseUrl + "\nofficial",
  ).toString("base64");
  assert.equal(deepSeekVoiceKey(config, storage, "", {}), "official");
});

test("Same-gateway mode explicitly routes both text and Pilot to the pinned Flash model", async () => {
  const { DeepSeekTransport, gatewayModel } = require("../app/deepseek");
  let count = 0;
  async function req(url, init) {
    count++;
    assert.equal(url, "https://apic1.ohmycdn.com/v1/chat/completions");
    assert.equal(init.headers.Authorization, "Bearer fixture-gateway");
    assert.equal(init.redirect, "error");
    const body = JSON.parse(init.body);
    assert.equal(body.model, "deepseek/deepseek-v4.1-flash-1214");
    return Response.json({
      choices: [
        {
          message: {
            content: body.tools ? "ok" : JSON.stringify({ answer: "text-ok" }),
          },
        },
      ],
    });
  }
  const ctrl = new AbortController();
  const wire = new DeepSeekTransport("fixture-gateway", req, true);
  assert.equal(wire.model, gatewayModel);
  await wire.send({ model: "ignored" }, [], () => [], ctrl.signal, {});
  assert.equal(
    (await query("fixture-gateway", "test", ctrl.signal, req, true)).answer,
    "text-ok",
  );
  assert.equal(count, 2);
});
test("DeepSeek prefill mirrors the action prefix with a one-token non-stream cap", async () => {
  const { DeepSeekTransport } = require("../app/deepseek");
  let request;
  const wire = new DeepSeekTransport("fixture", async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    request = JSON.parse(init.body);
    return Response.json({
      choices: [{ message: { content: ".", finish_reason: "length" } }],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 1,
        total_tokens: 101,
        prompt_cache_hit_tokens: 70,
      },
    });
  });
  const base = {
    model: "deepseek-flash",
    instructions: "Follow instructions.",
    allowQuestions: true,
  };
  const checkpoint = () => [
    {
      role: "user",
      content: [
        { type: "input_text", text: "Latest screen" },
        { type: "input_image", image_url: "data:image/jpeg;base64,a" },
      ],
    },
  ];
  const times = {};
  const result = await wire.prefill(
    base,
    checkpoint,
    new AbortController().signal,
    times,
  );
  assert.equal(request.model, "deepseek-flash");
  assert.equal(request.stream, false);
  assert.equal(request.max_tokens, 1);
  assert.deepEqual(request.thinking, { type: "disabled" });
  assert.match(request.messages[0].content, /^Follow instructions\.\n/);
  assert.equal(
    request.tools[0].function.parameters.properties.actions,
    undefined,
  );
  assert(request.tools[0].function.parameters.properties.commands);
  assert.match(request.messages[0].content, /Output one supplied tool call/);
  assert.equal(request.messages[1].content[0].text, "Latest screen");
  assert.deepEqual(request.messages[1].content[1], {
    type: "image_url",
    image_url: { url: "data:image/jpeg;base64,a" },
  });
  assert.equal(request.messages.at(-1).role, "user");
  assert.equal(request.tools[0].function.name, "desktop");
  assert.equal(request.tools[1].function.name, "ask_user");
  assert.equal(result.usage.input_tokens_details.cached_tokens, 70);
  assert(times.network >= 0);
});
test("Terra is gateway-only for Pilot and text tasks", async () => {
  const {
    DeepSeekTransport,
    terraModel,
    gatewayModel,
  } = require("../app/deepseek");
  const signal = new AbortController().signal;
  assert.equal(
    new DeepSeekTransport("fixture", fetch, false, terraModel).model,
    "deepseek-flash",
  );
  assert.equal(
    new DeepSeekTransport("fixture", fetch, true, "unknown").model,
    gatewayModel,
  );
  const req = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(url, "https://apic1.ohmycdn.com/v1/chat/completions");
    assert.equal(body.model, "openai/gpt-6.1-terra");
    assert.equal(body.thinking, undefined);
    assert.equal(body.max_tokens, undefined);
    assert.equal(body.max_completion_tokens, 4096);
    assert.equal(body.reasoning_effort, "low");
    return Response.json({
      choices: [
        {
          message: {
            content: body.tools ? "ok" : JSON.stringify({ answer: "ok" }),
          },
        },
      ],
    });
  };
  await new DeepSeekTransport("fixture", req, true, terraModel).send(
    {},
    [],
    () => [],
    signal,
    {},
  );
  assert.equal(
    (await query("fixture", "test", signal, req, true, terraModel)).answer,
    "ok",
  );
});
test("chat transport streams text and tool deltas to the supplied hooks", async () => {
  const { DeepSeekTransport } = require("../app/deepseek");
  const encoder = new TextEncoder();
  const lines = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"你好"}}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"世界"},"finish_reason":"stop"}]}\n\n',
    "data: [DONE]\n\n",
  ];
  const wire = new DeepSeekTransport(
    "fixture",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const line of lines) controller.enqueue(encoder.encode(line));
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    true,
  );
  const texts = [];
  const streamed = [];
  const times = {};
  let toolCalls = 0;
  const result = await wire.send(
    { model: "deepseek-flash", instructions: "noop" },
    [],
    () => [{ role: "user", content: "hi" }],
    new AbortController().signal,
    times,
    undefined,
    undefined,
    {
      text: (value) => texts.push(value),
      tool: () => toolCalls++,
      stream: (value) => streamed.push(value),
    },
  );
  assert.deepEqual(texts, ["你好", "你好世界"]);
  assert.deepEqual(
    streamed.map((value) => [value.kind, value.text]),
    [
      ["text", "你好"],
      ["text", "你好世界"],
    ],
  );
  assert.ok(times.headers >= 0);
  assert.ok(times.firstToken >= times.headers);
  assert.ok(times.network >= times.firstToken);
  assert.equal(toolCalls, 0);
  assert.equal(result.output[0].content[0].text, "你好世界");
});

test("chat transport warms the connection only through the real fetch", async () => {
  const { DeepSeekTransport } = require("../app/deepseek");
  let calls = 0;
  const wire = new DeepSeekTransport(
    "fixture",
    async () => {
      calls++;
      return Response.json({});
    },
    false,
  );
  wire.warm();
  assert.equal(calls, 0, "an injected request is never used for warming");
  const urls = [];
  wire.prewarm = async (url) => {
    urls.push(url);
    return new Response("{}");
  };
  wire.warmedAt = 0;
  wire.warm();
  wire.warm();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(urls, ["https://api.deepseek.com/models"]);
});

test("chat transport reports tool deltas so streamed narration can stop", async () => {
  const { DeepSeekTransport } = require("../app/deepseek");
  const encoder = new TextEncoder();
  const args = JSON.stringify({ commands: "move 10,10\ninspect" });
  const lines = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"desktop","arguments":""}}]}}]}\n\n',
    "data: " +
      JSON.stringify({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [{ index: 0, function: { arguments: args } }],
            },
            finish_reason: "tool_calls",
          },
        ],
      }) +
      "\n\n",
    "data: [DONE]\n\n",
  ];
  const wire = new DeepSeekTransport(
    "fixture",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const line of lines) controller.enqueue(encoder.encode(line));
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    true,
  );
  let tools = 0;
  const streamed = [];
  const stream = {
    started: false,
    prefix: "",
    feed() {},
  };
  const result = await wire.send(
    { model: "deepseek-flash", instructions: "noop" },
    [],
    () => [{ role: "user", content: "hi" }],
    new AbortController().signal,
    {},
    undefined,
    stream,
    { tool: () => tools++, stream: (value) => streamed.push(value) },
  );
  assert(tools > 0);
  assert(streamed.some((value) => value.kind === "tool"));
  assert.equal(
    require("../app/pilot/output").readable(streamed.at(-1)),
    "move 10,10\ninspect",
  );
  assert.equal(result.output[0].type, "custom_tool_call");
});
test("a model that writes a desktop call as text still produces a tool call", async () => {
  const { DeepSeekTransport } = require("../app/deepseek");
  const encoder = new TextEncoder();
  const markup =
    '<tool_result>{"name":"desktop","parameters":{"commands":"scroll 200"}}</tool_result>';
  const lines = [
    "data: " +
      JSON.stringify({
        choices: [{ index: 0, delta: { role: "assistant", content: markup } }],
      }) +
      "\n\n",
    "data: " +
      JSON.stringify({
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      }) +
      "\n\n",
    "data: [DONE]\n\n",
  ];
  const wire = new DeepSeekTransport(
    "fixture",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const line of lines) controller.enqueue(encoder.encode(line));
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    true,
  );
  const result = await wire.send(
    { model: "deepseek-flash", instructions: "noop" },
    [],
    () => [{ role: "user", content: "hi" }],
    new AbortController().signal,
    {},
  );
  assert.equal(result.output[0].type, "custom_tool_call");
  assert.equal(result.output[0].input, "scroll 200");
});
