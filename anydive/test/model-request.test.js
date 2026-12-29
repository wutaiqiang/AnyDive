const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isModernModel,
  completionOptions,
  chatEndpoint,
  chatHeaders,
  startRequest,
  readChat,
  chatCompletions,
} = require("../app/model-request");

const route = {
  host: "direct",
  base: "https://example.com/v1/",
  model: "deepseek-flash",
  key: "secret",
};

test("deliberative requests use bounded supported reasoning without mutating the foreground route", () => {
  const examples = [
    [
      { host: "direct", model: "deepseek-flash" },
      {
        thinking: { type: "enabled" },
        reasoning_effort: "low",
        max_tokens: 4096,
      },
    ],
    [
      { host: "qwen", model: "qwen3.8-flash" },
      { enable_thinking: true, reasoning_effort: "low", max_tokens: 4096 },
    ],
    [
      { host: "qwen", model: "qwen3-vl-plus" },
      { enable_thinking: true, thinking_budget: 1024, max_tokens: 4096 },
    ],
    [
      { host: "compatible", model: "qwen/qwen3-vl-plus" },
      { enable_thinking: true, thinking_budget: 1024, max_tokens: 4096 },
    ],
    [
      { host: "gateway", model: "openai/gpt-5.1" },
      { reasoning_effort: "low", max_completion_tokens: 4096 },
    ],
    [{ host: "qwen", model: "qwen-vl-max" }, { max_tokens: 4096 }],
    [
      { host: "inkling", model: "thinkingmachines/Inkling-2-Small" },
      { reasoning_effort: "low", max_tokens: 4096 },
    ],
    [{ host: "compatible", model: "unknown-local" }, { max_tokens: 4096 }],
    [{ host: "ollama", model: "local-model" }, { max_tokens: 4096 }],
  ];
  for (const [config, expected] of examples) {
    const original = Object.freeze({ ...config, effort: "none" });
    const fastBefore = completionOptions(original, "fast");
    assert.deepEqual(completionOptions(original, "deliberate"), expected);
    assert.deepEqual(completionOptions(original, "fast"), fastBefore);
    assert.equal(original.effort, "none");
  }
});

test("model request profiles centralize reasoning and output limits", () => {
  assert.equal(isModernModel("openai/gpt-6.1-terra"), true);
  assert.equal(isModernModel("deepseek-flash"), false);
  assert.deepEqual(
    completionOptions(
      { host: "direct", model: "deepseek-flash", effort: "none" },
      "task",
    ),
    { thinking: { type: "disabled" }, max_tokens: 2048 },
  );
  assert.deepEqual(
    completionOptions({ host: "direct", model: "deepseek-flash" }, "fast"),
    {
      thinking: { type: "disabled" },
      temperature: 0,
      max_tokens: 512,
    },
  );
  assert.deepEqual(
    completionOptions(
      { host: "gateway", model: "openai/gpt-6.1-terra", effort: "low" },
      "task",
    ),
    { reasoning_effort: "low", max_completion_tokens: 4096 },
  );
  assert.deepEqual(
    completionOptions(
      { host: "gateway", model: "openai/gpt-6.1-terra" },
      "fast",
    ),
    {
      reasoning_effort: "none",
      temperature: 0,
      max_completion_tokens: 512,
    },
  );
  assert.deepEqual(
    completionOptions({ host: "custom", model: "local-model" }, "fast"),
    { temperature: 0, max_tokens: 512 },
  );
  assert.throws(
    () => completionOptions(route, "unknown"),
    /Unknown model request profile/,
  );
});

test("endpoint and headers share one route contract", () => {
  assert.equal(chatEndpoint(route), "https://example.com/v1/chat/completions");
  assert.deepEqual(chatHeaders(route), { Authorization: "Bearer secret" });
  assert.deepEqual(
    chatHeaders(route, { "X-Title": "AnyDive", Authorization: "override" }),
    { Authorization: "override", "X-Title": "AnyDive" },
  );
  assert.deepEqual(
    chatHeaders({ host: "ollama", base: "http://localhost/v1", key: "secret" }),
    {},
  );
});

test("chat completions apply a profile, stream partials and report timing", async () => {
  let seen;
  const encoder = new TextEncoder();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const line of [
          'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"你"}}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{"content":"好"},"finish_reason":"stop"}]}\n\n',
          'data: {"choices":[],"usage":{"total_tokens":7}}\n\n',
          "data: [DONE]\n\n",
        ])
          controller.enqueue(encoder.encode(line));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
  const partials = [];
  let usage;
  const result = await chatCompletions(route, {
    profile: "fast",
    messages: [
      { role: "system", content: "Translate." },
      { role: "user", content: "hello" },
    ],
    headers: { "X-Test": "1" },
    request: async (url, init) => {
      seen = { url, init, body: JSON.parse(init.body) };
      return response;
    },
    onText: (text) => partials.push(text),
    onUsage: (value) => (usage = value),
  });
  assert.equal(seen.url, "https://example.com/v1/chat/completions");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.redirect, "error");
  assert.equal(seen.init.headers.Authorization, "Bearer secret");
  assert.equal(seen.init.headers["X-Test"], "1");
  assert.equal(seen.body.model, "deepseek-flash");
  assert.equal(seen.body.stream, true);
  assert.deepEqual(seen.body.thinking, { type: "disabled" });
  assert.equal(seen.body.temperature, 0);
  assert.equal(seen.body.max_tokens, 512);
  assert.equal(result.message.content, "你好");
  assert.equal(result.usage.total_tokens, 7);
  assert.equal(usage.total_tokens, 7);
  assert.deepEqual(partials, ["你", "你好"]);
  assert.ok(result.timing.headersMs >= 0);
  assert.ok(result.timing.bodyMs >= 0);
  assert.ok(result.timing.totalMs >= result.timing.headersMs);
  assert.ok(result.timing.firstTokenMs >= 0);
});

test("calls that do not request usage release a finished stream immediately", async () => {
  let source;
  let cancelled = 0;
  const body = new ReadableStream({
    start(controller) {
      source = controller;
    },
    cancel() {
      cancelled++;
    },
  });
  const pending = chatCompletions(route, {
    messages: [{ role: "user", content: "hello" }],
    request: async () =>
      new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
  });
  source.enqueue(
    Buffer.from(
      'data: {"choices":[{"index":0,"delta":{"content":"done"},"finish_reason":"stop"}]}\n\n',
    ),
  );
  const result = await pending;
  assert.equal(result.message.content, "done");
  assert.equal(cancelled, 1);
});

test("stream timing works without logging or callbacks and excludes empty/reasoning deltas", async () => {
  const diagnostics = require("../app/runtime-diagnostics");
  assert.equal(diagnostics.enabled(), false);
  const sse = (deltas, finish = "stop") =>
    new Response(
      deltas
        .map(
          (delta, i) =>
            "data: " +
            JSON.stringify({
              choices: [
                {
                  delta,
                  ...(i === deltas.length - 1 && { finish_reason: finish }),
                },
              ],
            }) +
            "\n\n",
        )
        .join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  for (const [deltas, finish, contentExpected] of [
    [
      [{ role: "assistant" }, { content: " " }, { content: "ok" }],
      "stop",
      true,
    ],
    [[{ reasoning_content: "thinking" }, { content: "" }], "stop", false],
    [
      [
        {
          tool_calls: [
            {
              index: 0,
              id: "a",
              type: "function",
              function: { name: "desktop", arguments: "" },
            },
          ],
        },
        {
          tool_calls: [
            { index: 0, function: { arguments: '{"commands":"click 1,2"}' } },
          ],
        },
      ],
      "tool_calls",
      true,
    ],
  ]) {
    const result = await chatCompletions(route, {
      messages: [],
      request: async () => sse(deltas, finish),
    });
    assert.equal(result.timing.firstTokenMs !== undefined, contentExpected);
    assert.ok(result.timing.firstByteMs >= 0);
    assert.ok(result.timing.firstByteMs <= result.timing.totalMs);
    if (contentExpected)
      assert.ok(result.timing.firstTokenMs >= result.timing.firstByteMs);
  }
});

test("shared timing accepts the Inkling reader, duplicate finish and usage-only tail", async (t) => {
  const diagnostics = require("../app/runtime-diagnostics");
  const events = [];
  diagnostics.configure((event, value) => events.push({ event, ...value }));
  t.after(() => diagnostics.configure());
  const opened = await startRequest({
    url: "https://example.invalid/v1/chat/completions",
    body: {},
    request: async () =>
      new Response(
        [
          { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
          {
            usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
          },
        ]
          .map((x) => "data: " + JSON.stringify(x) + "\n\n")
          .join("") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      ),
  });
  let received = 0;
  const result = await readChat({
    ...opened,
    reader: require("../app/inkling").read,
    onUsage() {},
    onBytes() {
      received++;
    },
  });
  assert.equal(result.message.content, "ok");
  assert.equal(result.usage.total_tokens, 5);
  assert.ok(received > 0);
  assert.ok(result.timing.firstTokenMs >= result.timing.firstByteMs);
  const final = events.filter(
    (r) => r.event === "model-request" && r.state === "completed",
  );
  assert.equal(final.length, 1);
  assert.equal(final[0].timing.firstByte, result.timing.firstByteMs);
  assert.equal(final[0].timing.firstToken, result.timing.firstTokenMs);
});

test("passive cache metrics do not wait for a stream tail or change the request", async (t) => {
  const diagnostics = require("../app/runtime-diagnostics");
  const events = [];
  diagnostics.configure((event, value) => events.push({ event, ...value }));
  t.after(() => diagnostics.configure());
  let cancelled = 0;
  let sent;
  const result = await chatCompletions(route, {
    messages: [{ role: "user", content: "hello" }],
    request: async (_, init) => {
      sent = JSON.parse(init.body);
      return new Response(
        new ReadableStream({
          start(c) {
            // Deliberately leave EOF open, as a compatible proxy sometimes does.
            c.enqueue(
              Buffer.from(
                'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":400,"prompt_cache_hit_tokens":256,"completion_tokens":1}}\n\n',
              ),
            );
          },
          cancel() {
            cancelled++;
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  });
  assert.equal(sent.stream_options, undefined);
  assert.equal(cancelled, 1);
  assert.equal(result.usageMetrics.cached, 256);
  const final = events.find(
    (r) => r.event === "model-request" && r.state === "completed",
  );
  assert.equal(final.usage.cacheReported, true);
  assert.equal(final.usage.cached, 256);
  assert.ok(final.timing.queue >= 0);
  assert.ok(final.timing.headers >= 0);
  assert.ok(final.timing.firstToken <= final.timing.total);
});

test("non-stream JSON captures usage without requiring a callback; missing usage remains unknown", async () => {
  for (const usage of [
    undefined,
    { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } },
  ]) {
    const result = await chatCompletions(route, {
      messages: [],
      stream: false,
      request: async () =>
        Response.json({
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          usage,
        }),
    });
    assert.equal(result.usageMetrics.cacheReported, !!usage);
    assert.equal(result.usageMetrics.cached, usage ? 0 : undefined);
  }
});

test("startRequest combines caller cancellation and timeouts", async () => {
  const controller = new AbortController();
  let calls = 0;
  const request = (_, { signal }) => {
    calls++;
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });
  };
  controller.abort();
  await assert.rejects(
    startRequest({
      url: "https://example.com",
      body: {},
      signal: controller.signal,
      request,
    }),
    { name: "AbortError" },
  );
  assert.equal(calls, 0);
  // AbortSignal.timeout uses an unref'd timer, so hold the test loop open.
  const keepAlive = setTimeout(() => {}, 50);
  try {
    await assert.rejects(
      startRequest({
        url: "https://example.com",
        body: {},
        timeoutMs: 15,
        request,
      }),
      { name: "TimeoutError" },
    );
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(calls, 1);
});

test("startRequest converts connection failures into an actionable host error", async () => {
  const failure = Object.assign(TypeError("fetch failed"), {
    cause: Object.assign(Error("connect timed out"), {
      code: "UND_ERR_CONNECT_TIMEOUT",
    }),
  });
  await assert.rejects(
    startRequest({
      url: "https://api.openai.com/v1/models",
      body: {},
      request: async () => {
        throw failure;
      },
    }),
    (error) =>
      error.code === "UND_ERR_CONNECT_TIMEOUT" &&
      /api\.openai\.com/.test(error.message) &&
      /network, VPN or proxy/.test(error.message),
  );
});

test("readChat keeps usage waiting opt-in and exposes provider errors", async () => {
  const signal = new AbortController().signal;
  const started = performance.now();
  const { message, timing } = await readChat({
    response: Response.json({
      choices: [{ finish_reason: "stop", message: { content: "ok" } }],
    }),
    signal,
    started,
    headersMs: 1,
  });
  assert.equal(message.content, "ok");
  assert.ok(timing.bodyMs >= 0);
  await assert.rejects(
    chatCompletions(route, {
      messages: [{ role: "user", content: "hello" }],
      request: async () => Response.json({ error: {} }, { status: 429 }),
      errorFor: (status) => Error("provider rejected " + status),
    }),
    /provider rejected 429/,
  );
});
