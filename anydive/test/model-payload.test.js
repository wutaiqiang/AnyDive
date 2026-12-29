const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gunzipSync, gzipSync } = require("node:zlib");
const {
  sanitizePayload,
  cleanPayload,
  headerSecrets,
  MAX_BYTES,
} = require("../app/model-payload");
const { createDiagnostics, sanitizeBundle } = require("../app/diagnostics");
const observation = require("../app/runtime-diagnostics");
const { chatCompletions, startRequest } = require("../app/model-request");
const { WorkScheduler } = require("../app/harness/scheduler");

const route = {
  host: "qwen",
  base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  model: "test-vlm",
  key: "LOCAL_PRIVATE_CREDENTIAL",
};
function fixture(t, { details = true, production = false, maxBytes } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-payload-"));
  const log = createDiagnostics({
    directory,
    build: { channel: production ? "production" : "internal" },
    version: "0.1.0",
    ...(maxBytes && { maxBytes }),
  });
  observation.configure(
    (event, fields) => log.record(event, fields),
    () => log.enabled,
    () => details,
  );
  t.after(() => {
    observation.configure(null);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return {
    log,
    directory,
    records: () => JSON.parse(gunzipSync(sanitizeBundle(log.bundle()))).records,
  };
}
const response = (content = "圈好了") =>
  Response.json({
    choices: [
      { message: { role: "assistant", content }, finish_reason: "stop" },
    ],
  });

test("JD Cloud latency metadata separates internal/public without exposing bearer tokens or deployment URLs", async (t) => {
  const f = fixture(t);
  const key = "FAKE_PRIVATE_JD_CREDENTIAL";
  for (const [family, base] of [
    ["jdcloud-internal", "http://inference-jdaip-inner-cn-north-1.jdcloud.com"],
    ["jdcloud-public", "https://inference-jdaip-cn-north-1.jdcloud.com"],
  ]) {
    await chatCompletions(
      {
        host: "inkling",
        base:
          base +
          "/queue-00000000000000000000000000000000/api/predict/private-test/v1",
        model: "thinkingmachines/Inkling-2-Small",
        key,
      },
      {
        messages: [{ role: "user", content: "test " + key }],
        request: async (_, options) => {
          assert.equal(options.headers.Authorization, "Bearer " + key);
          return response("ready " + key);
        },
      },
    );
    const rows = f.records();
    assert(
      rows.some(
        (r) =>
          r.event === "model-request" &&
          r.state === "completed" &&
          r.endpointFamily === family,
      ),
    );
    const serialized = JSON.stringify(rows);
    assert(!serialized.includes(key));
    assert(!serialized.includes("private-test"));
  }
});

test("internal request and response snapshots share the metadata trace and do not change the actual POST", async (t) => {
  const f = fixture(t);
  const messages = [
    {
      role: "user",
      content: [
        { type: "text", text: "圈出新闻 " + route.key },
        {
          type: "image_url",
          image_url: { url: "data:image/jpeg;base64,PRIVATE_PIXELS" },
        },
      ],
    },
  ];
  let posted;
  const result = await chatCompletions(route, {
    messages,
    request: async (_, options) => {
      posted = JSON.parse(options.body);
      assert.equal(options.headers.Authorization, "Bearer " + route.key);
      return response("已圈出 " + route.key);
    },
  });
  assert.deepEqual(posted.messages, messages);
  assert.equal(result.message.content, "已圈出 " + route.key);
  const rows = f.records();
  const payloads = rows.filter((r) => r.event === "model-payload");
  assert.deepEqual(
    payloads.map((r) => r.state),
    ["request", "completed"],
  );
  assert.equal(new Set(rows.map((r) => r.traceId)).size, 1);
  assert.match(
    payloads[0].requestBody.body.messages[0].content[0].text,
    /圈出新闻 \[redacted\]/,
  );
  assert.equal(
    payloads[0].requestBody.body.messages[0].content[1].omitted,
    true,
  );
  assert.equal(payloads[1].responseBody.body.content, "已圈出 [redacted]");
  assert.doesNotMatch(
    JSON.stringify(rows),
    /LOCAL_PRIVATE_CREDENTIAL|PRIVATE_PIXELS|base64|Bearer/,
  );
  assert(fs.existsSync(path.join(f.directory, "model-payloads.jsonl")));
  assert.equal(
    fs.statSync(path.join(f.directory, "model-payloads.jsonl")).mode & 0o777,
    0o600,
  );
  for (let i = 1; i < rows.length; i++)
    assert(rows[i].recordSequence > rows[i - 1].recordSequence);
});

test("headers, structured credentials, cookies, URLs and local paths are excluded on every sanitizer pass", () => {
  const original = {
    model: "vlm",
    headers: { Authorization: "PRIVATE_AUTH" },
    api_key: "PRIVATE_KEY",
    messages: [
      {
        role: "user",
        content:
          "Cookie: SID=PRIVATE_COOKIE\npassword=PRIVATE_PASSWORD\nhttps://private.example/page?token=PRIVATE_URL /Users/private/files",
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "desktop",
          apiKey: "PRIVATE_NESTED",
          parameters: {
            type: "object",
            credentials: "PRIVATE_CREDS",
            properties: { commands: { type: "string" } },
          },
        },
      },
    ],
  };
  const saved = sanitizePayload(original, "request");
  const twice = cleanPayload(saved, "request");
  assert.doesNotMatch(
    JSON.stringify(twice),
    /PRIVATE_|private.example|\/Users\/|Authorization/,
  );
  assert.equal(twice.body.tools[0].function.name, "desktop");
  assert.equal(original.tools[0].function.apiKey, "PRIVATE_NESTED");
  assert.deepEqual(
    headerSecrets({
      Authorization: "Bearer secret_value",
      Cookie: "SID=one_value; csrf=two_value",
    }),
    [
      "Bearer secret_value",
      "secret_value",
      "SID=one_value; csrf=two_value",
      "one_value",
      "two_value",
    ],
  );
});

test("payload budgets prefer the newest turn, mark truncation and remain uploadable", () => {
  const messages = Array.from({ length: 60 }, (_, i) => ({
    role: "user",
    content: ("历史" + i).repeat(12000),
  }));
  messages.push({ role: "user", content: "最新指令：向下滚动一点" });
  const value = sanitizePayload({ model: "vlm", messages }, "request");
  assert.equal(value.truncated, true);
  assert.equal(value.body.messages.at(-1).content, "最新指令：向下滚动一点");
  assert(Buffer.byteLength(JSON.stringify(value)) <= MAX_BYTES);
  const again = cleanPayload(value, "request");
  assert(Buffer.byteLength(JSON.stringify(again)) <= MAX_BYTES);
  assert.equal(again.body.messages.at(-1).content, "最新指令：向下滚动一点");
  const circular = {};
  circular.self = circular;
  assert(sanitizePayload({ messages: [circular] }, "request").truncated);
});

test("actual long planner POST keeps consumed knowledge and observation lineage outside clipped text", async (t) => {
  const f = fixture(t);
  const knowledge = require("../app/handbook").tipsFor("微信搜索联系人", {
    answeredChoice: true,
  });
  const context = {
    instruction: "Act on the current request only.",
    conversation: {
      previousTurns: Array.from({ length: 12 }, (_, id) => ({
        id,
        answer: "旧对话".repeat(1200),
      })),
    },
    request: "选择确认的联系人",
    goal: { id: 17, revision: 4, scope: "desktop" },
    handbook: knowledge,
    hotkeys: require("../app/handbook/hotkeys").context("网页往下滑一点", {
      app: "Safari",
      platform: "darwin",
    }),
    observations: [
      {
        source: "screen",
        frame: 321,
        capturedAt: 100,
        analyzedAt: 900,
        contextMatched: false,
        summary: "PRIVATE_SCREEN",
        facts: [],
      },
      {
        source: "camera",
        frame: 15,
        capturedAt: 200,
        analyzedAt: 950,
        contextMatched: true,
        summary: "PRIVATE_CAMERA",
      },
    ],
    history: [{ frame: 88, commands: "PRIVATE_ACTION" }],
    navigationFeedback: {
      outcome: "still-list",
      label: "PRIVATE_LABEL",
      dispatchedFrame: 88,
      observedFrame: 89,
      attempts: 1,
    },
    keyboardNavigation: {
      kind: "control",
      dispatchedFrame: 89,
      observedFrame: 90,
      attempts: 1,
      misses: 0,
      pending: false,
      screenChanged: true,
      policy: "PRIVATE_CONTEXT",
    },
  };
  const messages = [
    { role: "system", content: "Operate by sight." },
    { role: "user", content: JSON.stringify(context) },
    {
      role: "user",
      content: [
        { type: "text", text: JSON.stringify({ frame: 90 }) },
        {
          type: "image_url",
          image_url: { url: "data:image/jpeg;base64,PRIVATE_PIXELS" },
        },
      ],
    },
  ];
  await chatCompletions(route, {
    messages,
    request: async (_, options) => {
      assert.deepEqual(
        JSON.parse(options.body).messages,
        messages,
        "diagnostics must not compact the actual model input",
      );
      return response();
    },
  });
  const snapshot = f
    .records()
    .find(
      (r) => r.event === "model-payload" && r.state === "request",
    ).requestBody;
  assert.equal(snapshot.truncated, true);
  assert.throws(
    () => JSON.parse(snapshot.body.messages[1].content),
    "the text itself may still be clipped",
  );
  const summary = snapshot.contextSummary[0];
  assert.equal(summary.messageIndex, 1);
  assert.equal(summary.goalId, 17);
  assert.equal(summary.goalRevision, 4);
  assert.equal(summary.previousTurnCount, 12);
  assert.equal(summary.historyCount, 1);
  assert.equal(
    summary.contextBytes,
    Buffer.byteLength(JSON.stringify(context)),
  );
  assert.equal(
    summary.historyBytes,
    Buffer.byteLength(JSON.stringify(context.history)),
  );
  assert.equal(
    summary.conversationBytes,
    Buffer.byteLength(JSON.stringify(context.conversation)),
  );
  assert(summary.instructionBytes > 0);
  assert.equal(summary.toolBytes, 0);
  assert.equal(summary.handbook.count, knowledge.length);
  assert(summary.handbook.entries.includes("wechat-contacts"));
  assert(summary.handbook.entries.includes("wechat-answered-choice"));
  assert(summary.hotkeys.entries.includes("browser-scroll"));
  assert.deepEqual(
    summary.observations.map((o) => [o.source, o.frame, o.contextMatched]),
    [
      ["screen", 321, false],
      ["camera", 15, true],
    ],
  );
  assert.deepEqual(summary.navigation, {
    outcome: "still-list",
    dispatchedFrame: 88,
    observedFrame: 89,
    attempts: 1,
  });
  assert.deepEqual(summary.keyboardNavigation, {
    kind: "control",
    dispatchedFrame: 89,
    observedFrame: 90,
    attempts: 1,
    misses: 0,
    pending: false,
    screenChanged: true,
  });
  assert.doesNotMatch(
    JSON.stringify(summary),
    /PRIVATE_|旧对话|选择|contacts.*联系人/,
  );
  assert(Buffer.byteLength(JSON.stringify(snapshot)) <= MAX_BYTES);
  assert.deepEqual(
    cleanPayload(snapshot, "request").contextSummary,
    snapshot.contextSummary,
  );
});

test("persisted context summaries cannot smuggle arbitrary text, images or synthetic handbook IDs", () => {
  const snapshot = cleanPayload(
    {
      body: { model: "test", messages: [] },
      contextSummary: [
        {
          messageIndex: 1,
          goalId: "PRIVATE_GOAL",
          historyCount: -1,
          handbook: {
            count: 50000,
            entries: ["mail", "PRIVATE_RULE", "mail"],
            raw: "PRIVATE_TIP",
          },
          hotkeys: { count: 1, entries: ["browser-scroll", "PRIVATE_KEY"] },
          observations: [
            {
              source: "screen",
              frame: 3,
              contextMatched: true,
              summary: "PRIVATE_IMAGE",
              sourceKey: "PRIVATE_TOKEN",
            },
            { source: "PRIVATE_CAMERA", frame: 5 },
          ],
          navigation: {
            outcome: "opened",
            dispatchedFrame: 3,
            label: "PRIVATE_TARGET",
          },
          keyboardNavigation: {
            kind: "app",
            attempts: -1,
            pending: "PRIVATE_STATE",
            chord: "PRIVATE_KEY",
            observedFrame: 5,
            policy: "PRIVATE_POLICY",
          },
          raw: "PRIVATE_SECRET",
        },
      ],
    },
    "request",
  );
  assert.doesNotMatch(JSON.stringify(snapshot.contextSummary), /PRIVATE_/);
  assert.equal(snapshot.contextSummary[0].handbook.count, 999);
  assert.deepEqual(snapshot.contextSummary[0].handbook.entries, ["mail"]);
  assert.equal(snapshot.contextSummary[0].observations.length, 1);
  assert.equal(snapshot.contextSummary[0].historyCount, undefined);
  assert.deepEqual(snapshot.contextSummary[0].keyboardNavigation, {
    kind: "app",
    observedFrame: 5,
  });
});

test("Responses input parts expose the same bounded checkpoint metadata without parsing images", () => {
  const snapshot = sanitizePayload(
    {
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: JSON.stringify({
                instruction: "Read only",
                request: "今天收到几封",
                handbook: [],
                observations: [],
              }),
            },
            {
              type: "input_image",
              image_url: "data:image/png;base64,PRIVATE_IMAGE",
            },
          ],
        },
      ],
    },
    "request",
  );
  assert.equal(snapshot.contextSummary[0].partIndex, 0);
  assert.equal(snapshot.contextSummary[0].handbook.count, 0);
  assert.deepEqual(snapshot.contextSummary[0].observations, []);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_IMAGE/);
});

test("metadata-only and production modes never persist request content", async (t) => {
  for (const options of [{ details: false }, { production: true }]) {
    const f = fixture(t, options);
    await chatCompletions(route, {
      messages: [{ role: "user", content: "PRIVATE_PROMPT" }],
      request: async () => response("PRIVATE_ANSWER"),
    });
    assert(!fs.existsSync(path.join(f.directory, "model-payloads.jsonl")));
    if (!options.production)
      assert.doesNotMatch(
        JSON.stringify(f.records()),
        /PRIVATE_PROMPT|PRIVATE_ANSWER|model-payload/,
      );
  }
});

test("HTTP failures retain a sanitized vendor explanation without consuming the caller's response", async (t) => {
  const f = fixture(t);
  const rejected = Response.json(
    {
      error: {
        code: "InvalidParameter.Unsupported",
        message: "tools unsupported; " + route.key,
        param: "tools",
      },
    },
    { status: 400 },
  );
  let count = 0;
  await assert.rejects(
    chatCompletions(route, {
      messages: [{ role: "user", content: "画圣诞树" }],
      request: async () => {
        count++;
        return rejected;
      },
    }),
    /400/,
  );
  assert.equal(count, 1);
  assert.equal((await rejected.json()).error.param, "tools");
  const failed = f
    .records()
    .find((r) => r.event === "model-payload" && r.state === "failed");
  assert.equal(failed.responseBody.body.error.param, "tools");
  assert.equal(
    failed.responseBody.body.error.message,
    "tools unsupported; [redacted]",
  );
  assert.doesNotMatch(JSON.stringify(f.records()), /LOCAL_PRIVATE_CREDENTIAL/);
});

test("a broken stream keeps its partial response and vendor error on the same trace", async (t) => {
  const f = fixture(t);
  const data =
    "data: " +
    JSON.stringify({
      choices: [{ index: 0, delta: { content: "准备圈出 " + route.key } }],
    }) +
    "\n\n" +
    "event: error\ndata: " +
    JSON.stringify({
      code: "InvalidParameter",
      message: "frame rejected " + route.key,
    }) +
    "\n\n";
  await assert.rejects(
    chatCompletions(route, {
      messages: [{ role: "user", content: "圈出来" }],
      request: async () =>
        new Response(data, {
          headers: { "content-type": "text/event-stream" },
        }),
    }),
    /model stream failed/,
  );
  const rows = f.records();
  const failed = rows.find(
    (r) => r.event === "model-payload" && r.state === "failed",
  );
  assert.equal(failed.responseBody.body.partial, true);
  assert.equal(failed.responseBody.body.content, "准备圈出 [redacted]");
  assert.equal(
    failed.responseBody.body.error.message,
    "frame rejected [redacted]",
  );
  assert.equal(new Set(rows.map((r) => r.traceId)).size, 1);
  assert.doesNotMatch(JSON.stringify(rows), /LOCAL_PRIVATE_CREDENTIAL/);
});

test("a cancelled queued request does not claim a POST was sent", async (t) => {
  const f = fixture(t);
  const scheduler = new WorkScheduler({ capacity: 1 });
  const held = await scheduler.acquire();
  const controller = new AbortController();
  let sent = 0;
  const pending = startRequest({
    url: route.base,
    body: { model: route.model },
    scheduler,
    signal: controller.signal,
    request: async () => {
      sent++;
      return response();
    },
  });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  held.release();
  assert.equal(sent, 0);
  assert(
    !f
      .records()
      .some((row) => row.event === "model-payload" && row.state === "request"),
  );
});

test("payload rotation cannot evict the Goal and speech timeline", (t) => {
  const f = fixture(t, { maxBytes: 4096 });
  f.log.record("goal", { operation: "continue", status: "paused" });
  for (let i = 0; i < 30; i++)
    f.log.record("model-payload", {
      traceId: i,
      state: "request",
      requestBody: sanitizePayload(
        { messages: [{ role: "user", content: "上下文".repeat(300) }] },
        "request",
      ),
    });
  assert(f.records().some((row) => row.event === "goal"));
  assert(fs.existsSync(path.join(f.directory, "model-payloads.jsonl.2")));
});

test("untrusted outbox payloads are sanitized again before uploading", () => {
  const raw = {
    schema: 1,
    build: { channel: "internal" },
    records: [
      {
        event: "model-payload",
        time: "2026-12-26T08:00:00.000Z",
        session: "01234567-89ab-cdef-0123-456789abcdef",
        state: "request",
        traceId: 1,
        requestBody: {
          body: {
            model: "vlm",
            Authorization: "PRIVATE_HEADER",
            messages: [
              {
                role: "user",
                content: [
                  { type: "image_url", image_url: { url: "PRIVATE_PIXELS" } },
                  { type: "text", text: "api_key=PRIVATE_KEY" },
                ],
              },
            ],
          },
        },
      },
    ],
  };
  const clean = JSON.parse(
    gunzipSync(sanitizeBundle(gzipSync(JSON.stringify(raw)))),
  );
  assert.doesNotMatch(JSON.stringify(clean), /PRIVATE_|Authorization/);
  assert.equal(
    clean.records[0].requestBody.body.messages[0].content[0].omitted,
    true,
  );
});

test("Responses HTTP transport uses the same bounded trace and releases cancelled noncooperative readers", async (t) => {
  const f = fixture(t);
  const { Transport } = require("../app/pilot/transport");
  let posted;
  const transport = new Transport(route.key, {
    request: async (_, options) => {
      posted = JSON.parse(options.body);
      return Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "HTTP answer" }],
          },
        ],
      });
    },
  });
  transport.http = true;
  const signal = new AbortController().signal;
  const result = await transport.send(
    { model: "test-vlm", instructions: "Be concise", store: false },
    [],
    () => [{ role: "user", content: "hello" }],
    signal,
    {},
    () => {},
  );
  assert.equal(result.status, "completed");
  assert.equal(posted.input[0].content, "hello");
  const rows = f.records();
  assert(
    rows.every((r) => r.apiPath === "responses" && r.httpMethod === "POST"),
  );
  assert.equal(
    rows.find((r) => r.requestBody).requestBody.body.input[0].content,
    "hello",
  );
  assert.equal(
    rows.find((r) => r.responseBody).responseBody.body.output[0].content[0]
      .text,
    "HTTP answer",
  );
  const controller = new AbortController(),
    reached = Promise.withResolvers();
  transport.request = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json() {
      reached.resolve();
      return new Promise(() => {});
    },
  });
  const stuck = transport.post(
    { model: "test-vlm", input: [] },
    controller.signal,
    {},
  );
  await reached.promise;
  controller.abort();
  await assert.rejects(stuck, { name: "AbortError" });
  assert.equal(
    require("../app/harness/scheduler").modelScheduler.snapshot().active,
    0,
  );
  assert.equal(
    f
      .records()
      .filter((r) => r.event === "model-request")
      .at(-1).state,
    "cancelled",
  );
});

test("a broken detailed logger does not change the model answer or retry the POST", async (t) => {
  let calls = 0;
  observation.configure(
    () => {
      throw Error("disk failure");
    },
    () => true,
    () => true,
  );
  t.after(() => observation.configure(null));
  const result = await chatCompletions(route, {
    messages: [{ role: "user", content: "hello" }],
    request: async () => {
      calls++;
      return response();
    },
  });
  assert.equal(result.message.content, "圈好了");
  assert.equal(calls, 1);
});

test("cookie tails and credentials nested in JSON text are redacted", () => {
  const nested = JSON.stringify({
    context: JSON.stringify({
      password: "PRIVATE_PASSWORD",
      api_key: "PRIVATE_KEY",
      Authorization: "Bearer PRIVATE_AUTH",
      Cookie: "SID=PRIVATE_COOKIE; csrf=PRIVATE_CSRF",
    }),
  });
  const value = sanitizePayload(
    {
      messages: [
        {
          role: "user",
          content: nested + "\nCookie: SID=PRIVATE_SID; csrf=PRIVATE_SECOND",
        },
      ],
    },
    "request",
  );
  assert.doesNotMatch(
    JSON.stringify(cleanPayload(value, "request")),
    /PRIVATE_/,
  );
});
