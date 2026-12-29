const test = require("node:test");
const assert = require("node:assert/strict");
const { configureAuxiliary } = require("../app/inkling");
const { chatCompletions } = require("../app/model-request");
const route = {
  host: "inkling",
  model: "Inkling-2-Small",
  base: "https://fixture.invalid/v1",
};
const messages = () => [
  { role: "system", content: "Return JSON describing visible evidence." },
  {
    role: "user",
    content: [
      { type: "text", text: "Check this frame, not an earlier result." },
      { type: "image_url", image_url: { url: "data:image/png;base64,test" } },
    ],
  },
];
const sse = (...events) =>
  new Response(
    events.map((row) => `data: ${JSON.stringify(row)}\n\n`).join("") +
      "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } },
  );

test("Inkling visual helpers reserve reasoning headroom without changing deadlines or caller messages", () => {
  for (const budget of [240, 512, 1024, 4096]) {
    const original = messages();
    const snapshot = structuredClone(original);
    const body = {
      messages: original,
      max_tokens: budget,
      reasoning_effort: "none",
      stream: true,
    };
    assert.equal(configureAuxiliary(body, "fast"), true);
    assert.equal(body.max_tokens, Math.max(2048, budget));
    assert.equal(body.reasoning_effort, "none");
    assert.deepEqual(body.stream_options, { include_usage: true });
    assert.match(body.messages[0].content, /under 120 characters/);
    assert.deepEqual(original, snapshot);
    assert.equal(body.timeoutMs, undefined);
  }
});

test("do not enlarge tools, text classifiers, warmups, task or slow reasoning caps", () => {
  for (const profile of ["task", "prefill", "deliberate"])
    for (const max_tokens of [1, 240, 4096]) {
      const body = { messages: messages(), max_tokens };
      assert.equal(configureAuxiliary(body, profile), false);
      assert.equal(body.max_tokens, max_tokens);
    }
  for (const body of [
    { messages: [{ role: "user", content: "Classify." }], max_tokens: 220 },
    { messages: messages(), tools: [{ type: "function" }], max_tokens: 512 },
    { messages: messages(), max_tokens: 0 },
    { messages: messages(), max_tokens: "240" },
  ]) {
    const original = structuredClone(body);
    assert.equal(configureAuxiliary(body, "fast"), false);
    assert.deepEqual(body, original);
  }
});

test("shared Inkling helper path gets complete JSON and accounts for the reasoning tail", async () => {
  let sent,
    count = 0;
  const result = await chatCompletions(route, {
    profile: "fast",
    messages: messages(),
    max_tokens: 240,
    request: async (_url, options) => {
      count++;
      sent = JSON.parse(options.body);
      return sse(
        { choices: [{ delta: { reasoning: "brief private reasoning" } }] },
        {
          choices: [
            {
              delta: { content: '{"outcome":"uncertain","evidence":""}' },
              finish_reason: "stop",
            },
          ],
        },
        {
          choices: [],
          usage: {
            prompt_tokens: 590,
            completion_tokens: 595,
            completion_tokens_details: { reasoning_tokens: 480 },
          },
        },
      );
    },
  });
  assert.equal(count, 1);
  assert.equal(sent.max_tokens, 2048);
  assert.equal(sent.reasoning_effort, "none");
  assert.equal(result.usageMetrics.reasoning, 480);
  assert.equal(JSON.parse(result.message.content).outcome, "uncertain");
});

test("another model keeps its caller budget and no optional usage tail", async () => {
  let sent;
  await chatCompletions(
    { ...route, model: "different-model" },
    {
      profile: "fast",
      messages: messages(),
      max_tokens: 240,
      request: async (_url, options) => {
        sent = JSON.parse(options.body);
        return sse({
          choices: [{ delta: { content: "{}" }, finish_reason: "stop" }],
        });
      },
    },
  );
  assert.equal(sent.max_tokens, 240);
  assert.equal(sent.stream_options, undefined);
});

test("an output limit still rejects the partial answer without replaying the request", async () => {
  let count = 0;
  await assert.rejects(
    chatCompletions(route, {
      profile: "fast",
      messages: messages(),
      max_tokens: 512,
      request: async () => {
        count++;
        return sse({
          choices: [
            { delta: { content: '{"found":' }, finish_reason: "length" },
          ],
        });
      },
    }),
    (error) =>
      error.finishReason === "length" && error.protocolStage === "output-limit",
  );
  assert.equal(count, 1);
});

test("caller cancellation still cancels Inkling's unfinished usage tail", async () => {
  const controller = new AbortController();
  let reader,
    cancelled = false;
  const pending = chatCompletions(route, {
    profile: "fast",
    messages: messages(),
    signal: controller.signal,
    request: async () =>
      new Response(
        new ReadableStream({
          start(stream) {
            reader = stream;
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  });
  while (!reader) await new Promise((resolve) => setImmediate(resolve));
  reader.enqueue(
    Buffer.from(
      'data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}]}\n\n',
    ),
  );
  controller.abort(new DOMException("New frame", "AbortError"));
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(cancelled, true);
});
