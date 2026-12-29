const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gunzipSync } = require("node:zlib");
const { createDiagnostics, sanitizeBundle } = require("../app/diagnostics");
const observation = require("../app/runtime-diagnostics");
const { chatCompletions, startRequest } = require("../app/model-request");
const { responseErrorFields } = require("../app/model-error");
const { WorkScheduler } = require("../app/harness/scheduler");
const { NarrationPlayback } = require("../app/narration-playback");
const route = {
  host: "qwen",
  base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  model: "qwen3.8-flash",
  key: "SECRET_KEY",
};
const requestId = "01234567-89ab-cdef-0123-456789abcdef";
function fixture(t) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "anydive-observation-"),
  );
  const log = createDiagnostics({
    directory,
    build: { channel: "internal" },
    version: "0.1.0",
  });
  observation.configure((event, values) => log.record(event, values));
  t.after(() => {
    observation.configure(null);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return () => JSON.parse(gunzipSync(sanitizeBundle(log.bundle()))).records;
}
const messages = [
  {
    role: "user",
    content: [
      { type: "text", text: "PRIVATE_PROMPT" },
      { type: "image_url", image_url: { url: "PRIVATE_IMAGE" } },
    ],
  },
];
const answer = () =>
  new Response(
    JSON.stringify({
      choices: [
        {
          message: { role: "assistant", content: "PRIVATE_ANSWER" },
          finish_reason: "stop",
        },
      ],
    }),
    { headers: { "content-type": "application/json" } },
  );

test("model queue latency survives diagnostic sanitization without endpoint or key", async (t) => {
  const records = fixture(t);
  let now = 0;
  const scheduler = new WorkScheduler({ capacity: 1, clock: () => now });
  const held = await scheduler.acquire();
  const pending = chatCompletions(route, {
    messages,
    scheduler,
    request: async () => answer(),
  });
  now = 27;
  held.release();
  await pending;
  const rows = records();
  assert.equal(rows.find((row) => row.state === "headers").timing.queue, 27);
  assert.doesNotMatch(JSON.stringify(rows), /SECRET|PRIVATE|https:/);
});

test("timeouts distinguish local queue, waiting for headers and reading body without automatic resubmission", async (t) => {
  const records = fixture(t);
  for (const phase of ["queue", "headers", "body"]) {
    const scheduler = new WorkScheduler({ capacity: 1 });
    const held = phase === "queue" ? await scheduler.acquire() : null;
    let posts = 0;
    const alive = setTimeout(() => {}, 200);
    try {
      await assert.rejects(
        chatCompletions(route, {
          messages,
          scheduler,
          timeoutMs: 20,
          request: () => {
            posts++;
            return phase === "headers"
              ? new Promise(() => {})
              : new Response(new ReadableStream({ start() {} }), {
                  headers: { "content-type": "text/event-stream" },
                });
          },
        }),
        { name: "TimeoutError" },
      );
      const row = records().findLast(
        (r) => r.event === "model-request" && r.state === "failed",
      );
      assert.equal(row.requestStage, phase);
      assert.equal(row.abortSource, "request-deadline");
      assert.equal(row.timeoutMs, 20);
      assert.equal(row.reason, "timeout");
      assert(Number.isFinite(row.timing.queue));
      assert(Number.isFinite(row.timing.total));
      assert.equal(posts, phase === "queue" ? 0 : 1);
      if (phase === "body") assert.equal(row.httpStatus, 200);
    } finally {
      held?.release();
      clearTimeout(alive);
    }
    assert.equal(scheduler.snapshot().active, 0);
  }
  assert.doesNotMatch(JSON.stringify(records()), /SECRET|PRIVATE|https:/);
});

test("caller freshness cancellation is distinct from the HTTP deadline", async (t) => {
  const records = fixture(t);
  const caller = new AbortController();
  await assert.rejects(
    chatCompletions(route, {
      messages,
      signal: caller.signal,
      timeoutMs: 90000,
      request: () => {
        caller.abort(new DOMException("Freshness expired", "TimeoutError"));
        return new Promise(() => {});
      },
    }),
    { name: "TimeoutError" },
  );
  const row = records().findLast((r) => r.state === "failed");
  assert.equal(row.requestStage, "headers");
  assert.equal(row.abortSource, "caller");
  assert.equal(row.timeoutMs, 90000);
});

test("read-only output truncation retains finish reason and reasoning usage through the uploaded log", async (t) => {
  const records = fixture(t);
  const usage = {
    prompt_tokens: 100,
    completion_tokens: 240,
    completion_tokens_details: { reasoning_tokens: 235 },
  };
  for (const streamed of [false, true]) {
    const choice = {
      index: 0,
      [streamed ? "delta" : "message"]: {
        role: "assistant",
        content: '{"summary":',
      },
      finish_reason: "length",
    };
    const body = { choices: [choice], usage };
    await assert.rejects(
      chatCompletions(
        { ...route, host: "inkling", model: "Inkling-2-Small" },
        {
          profile: "fast",
          messages,
          stream: streamed,
          max_tokens: 240,
          request: async () =>
            streamed
              ? new Response(
                  "data: " + JSON.stringify(body) + "\n\ndata: [DONE]\n\n",
                  { headers: { "content-type": "text/event-stream" } },
                )
              : Response.json(body),
        },
      ),
    );
  }
  const failures = records().filter(
    (row) => row.event === "model-request" && row.state === "failed",
  );
  assert.equal(failures.length, 2);
  for (const row of failures) {
    assert.equal(row.httpStatus, 200);
    assert.equal(row.reason, "output-limit");
    assert.equal(row.finishReason, "length");
    assert.equal(row.usage.output, 240);
    assert.equal(row.usage.reasoning, 235);
  }
  assert.equal(failures[1].protocolStage, "output-limit");
  assert.doesNotMatch(
    JSON.stringify(records()),
    /SECRET|PRIVATE|https:|summary/,
  );
});

test("protocol diagnostic fields are allowlisted and never accept vendor-controlled free text", () => {
  const { errorFields } = require("../app/diagnostics");
  const fields = errorFields(
    Object.assign(Error("The model sent an invalid response."), {
      finishReason: "SECRET_KEY",
      protocolStage: "PRIVATE_PROMPT",
    }),
  );
  assert.equal(fields.reason, "invalid-response");
  assert.equal(fields.finishReason, undefined);
  assert.equal(fields.protocolStage, undefined);
});

test("HTTP failure keeps code, request identity and safe request shape through upload, without retrying", async (t) => {
  const records = fixture(t);
  const response = new Response(
    JSON.stringify({
      error: {
        code: "Throttling.RateQuota",
        message: "PRIVATE_PROMPT SECRET_KEY",
      },
      request_id: requestId,
    }),
    { status: 429 },
  );
  let calls = 0;
  await assert.rejects(
    chatCompletions(route, {
      messages,
      request: async () => {
        calls++;
        return response;
      },
    }),
    /429/,
  );
  assert.equal(calls, 1);
  assert.equal(
    (await response.json()).error.code,
    "Throttling.RateQuota",
    "diagnostics did not consume the caller's body",
  );
  const rows = records();
  assert.deepEqual(
    rows.map((r) => r.state),
    ["started", "headers", "failed"],
  );
  assert.equal(new Set(rows.map((r) => r.traceId)).size, 1);
  assert.equal(rows.at(-1).providerCode, "Throttling.RateQuota");
  assert.equal(rows.at(-1).requestId, requestId);
  assert.equal(rows.at(-1).httpStatus, 429);
  assert.equal(rows[0].endpointFamily, "qwen-beijing");
  assert.equal(rows[0].imageCount, 1);
  assert.equal(rows[0].modelName, route.model);
  assert.doesNotMatch(
    JSON.stringify(rows),
    /PRIVATE|SECRET|Authorization|https:/,
  );
});

test("an HTTP 200 SSE failure retains its provider code and first-byte stage", async (t) => {
  const records = fixture(t);
  const data =
    "event: error\ndata: " +
    JSON.stringify({
      code: "InvalidParameter",
      message: "PRIVATE_PROMPT SECRET_KEY",
      request_id: requestId,
    }) +
    "\n\n";
  await assert.rejects(
    chatCompletions(route, {
      messages,
      request: async () =>
        new Response(data, {
          headers: { "Content-Type": "text/event-stream" },
        }),
    }),
    /InvalidParameter/,
  );
  const rows = records();
  assert.deepEqual(
    rows.map((r) => r.state),
    ["started", "headers", "streaming", "failed"],
  );
  assert.equal(rows.at(-1).httpStatus, 200);
  assert.equal(rows.at(-1).providerCode, "InvalidParameter");
  assert.equal(rows.at(-1).requestId, requestId);
  assert.equal(rows.at(-1).reason, "stream-error");
  assert.ok(rows[2].timing.firstByte >= 0);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|SECRET/);
});

test("user cancellation and transport failure are distinct, and the next request completes", async (t) => {
  const records = fixture(t);
  const controller = new AbortController();
  const aborted = startRequest({
    url: route.base,
    body: { model: route.model },
    signal: controller.signal,
    request: async (_, { signal }) => {
      controller.abort();
      throw signal.reason;
    },
  });
  await assert.rejects(aborted, { name: "AbortError" });
  await assert.rejects(
    startRequest({
      url: route.base,
      body: {},
      request: async () => {
        throw Object.assign(Error("PRIVATE_NETWORK"), { code: "ECONNRESET" });
      },
    }),
  );
  await chatCompletions(route, { messages, request: async () => answer() });
  const terminal = records().filter((r) =>
    ["completed", "failed", "cancelled"].includes(r.state),
  );
  assert.deepEqual(
    terminal.map((r) => r.state),
    ["cancelled", "failed", "completed"],
  );
  assert.equal(terminal[1].networkCode, "ECONNRESET");
  assert.equal(new Set(terminal.map((r) => r.traceId)).size, 3);
  assert.doesNotMatch(JSON.stringify(terminal), /PRIVATE|SECRET/);
});

test("diagnostics off or a broken logger cannot change request results", async (t) => {
  t.after(() => observation.configure(null));
  let observed = 0;
  observation.configure(
    () => observed++,
    () => false,
  );
  await chatCompletions(route, { messages, request: async () => answer() });
  assert.equal(observed, 0);
  observation.configure(() => {
    throw Error("logger failure");
  });
  const result = await chatCompletions(route, {
    messages,
    request: async () => answer(),
  });
  assert.equal(result.message.content, "PRIVATE_ANSWER");
});

test("HTTP diagnostic extraction is bounded and rejects untrusted error fields", async (t) => {
  const unknown = new Response(
    JSON.stringify({
      error: { code: "SECRET_KEY", message: "PRIVATE_PROMPT" },
      request_id: "PRIVATE_REQUEST",
    }),
    { status: 400 },
  );
  assert.deepEqual(await responseErrorFields(unknown), {});
  const oversized = new Response(" ".repeat(16385), {
    status: 500,
    headers: { "x-request-id": requestId },
  });
  assert.deepEqual(await responseErrorFields(oversized), { requestId });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = new Response(new ReadableStream({ start() {} }), {
    status: 500,
  });
  const waiting = responseErrorFields(stalled);
  t.mock.timers.tick(1201);
  assert.deepEqual(await waiting, {});
  void stalled.body.cancel();
});

test("playback diagnostics correlate chunks, duck and cancellation without recording audio", async (t) => {
  const records = fixture(t);
  const playback = new NarrationPlayback(() => {});
  const controller = new AbortController();
  const played = playback.play(
    { samples: new Float32Array(2400), sampleRate: 24000, speechId: 4 },
    controller.signal,
  );
  playback.receive({ id: 1, state: "playing", echoControlled: true });
  playback.duck(true);
  controller.abort();
  await assert.rejects(played, { name: "AbortError" });
  const rows = records();
  assert.deepEqual(
    rows.map((r) => r.state),
    ["started", "playing", "ducked", "cancelled"],
  );
  assert(rows.every((r) => r.speechId === 4 && r.playbackId === 1));
  assert.equal(rows.at(-1).wasPlaying, true);
  assert.equal(rows.at(-1).echoControlled, true);
  assert.equal(rows.at(-1).ducked, true);
  assert.doesNotMatch(JSON.stringify(rows), /samples|Float32|PRIVATE/);
});

test("a playback connection failure has a different reason from user cancellation", async (t) => {
  const records = fixture(t);
  const playback = new NarrationPlayback(() => {});
  const played = playback.play(
    { samples: new Float32Array(2400), sampleRate: 24000, speechId: 5 },
    new AbortController().signal,
  );
  playback.receive({ id: 1, state: "failed", reason: "audio-connection" });
  await assert.rejects(played, /playback failed/);
  assert.equal(records().at(-1).audioReason, "audio-connection");
  assert.equal(records().at(-1).wasPlaying, false);
  assert.equal(records().at(-1).state, "failed");
});
