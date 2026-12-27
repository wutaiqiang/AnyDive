const test = require("node:test");
const assert = require("node:assert/strict");
const { candidate, plan } = require("../app/screen-ink-skill");
const { intent } = require("../app/screen-ink-tool");
const { validScene, retentionSeconds } = require("../app/screen-ink");
const { OpenAIResponses } = require("../app/vercel");
const route = {
  host: "qwen",
  base: "https://example.test/v1",
  model: "fixture",
  key: "fixture",
};
const state = { revision: 3, drawing: false, pieces: [] };
const paths = [
  {
    color: "red",
    width: 6,
    durationMs: 240,
    path: [
      { op: "M", points: [200, 600] },
      { op: "Q", points: [500, 100, 800, 600] },
      { op: "L", points: [200, 600] },
      { op: "Z", points: [] },
    ],
  },
];
const call = (name, value) =>
  Response.json({
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call-1",
              type: "function",
              function: { name, arguments: JSON.stringify(value) },
            },
          ],
        },
        finish_reason: "tool_calls",
      },
    ],
  });

test("close-path omission has a unique normalization; other missing coordinates remain invalid", () => {
  const strokes = structuredClone(paths);
  delete strokes[0].path.at(-1).points;
  const drawing = intent({ requests: [{ action: "paths", strokes }] });
  assert.deepEqual(drawing.strokes[0].path.at(-1), ["Z"]);
  delete strokes[0].path[1].points;
  assert.throws(() => intent({ requests: [{ action: "paths", strokes }] }));
});

test("arbitrary drawings repair a rejected contract once without changing the subject or running effects", async () => {
  const posts = [];
  const result = await plan(route, "在屏幕上画一只动物", state, {
    request: async (_, options) => {
      const body = JSON.parse(options.body);
      posts.push(body);
      return call("screen_ink", {
        requests: [
          {
            action: "paths",
            strokes: paths,
            position: posts.length === 1 ? "center" : "",
          },
        ],
      });
    },
  });
  assert.equal(posts.length, 2);
  assert.equal(result.drawing.action, "paths");
  assert.match(posts[1].messages.at(-1).content, /No drawing was executed/);
  assert.match(posts[1].messages.at(-1).content, /kind\/text\/position/);
  assert.equal(
    JSON.parse(posts[1].messages[1].content).request,
    "在屏幕上画一只动物",
  );
});

test("drawing repair has a hard two-call limit and respects cancellation", async () => {
  let calls = 0;
  await assert.rejects(
    plan(route, "画一只动物", state, {
      request: async () => {
        calls++;
        return call("screen_ink", {
          requests: [{ action: "paths", position: "center", strokes: paths }],
        });
      },
    }),
  );
  assert.equal(calls, 2);
  const controller = new AbortController();
  calls = 0;
  await assert.rejects(
    plan(route, "画一只动物", state, {
      signal: controller.signal,
      request: async () => {
        calls++;
        controller.abort();
        return call("screen_ink", {
          requests: [{ action: "paths", strokes: paths }],
        });
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
});

test("routing recognizes drawing requests without interpreting their text or limiting subjects to templates", () => {
  for (const text of [
    "在屏幕上画一匹马",
    "请帮我写一个名字",
    "画一只戴帽子的鲸鱼",
    "我想让你在屏幕上写前程似锦",
    "draw a rocket",
  ])
    assert(candidate(text), text);
  for (const text of [
    "不要画猫",
    "他说画一只猫",
    "写一封邮件",
    "在文档里写你好",
    "在屏幕画猫然后打开微信",
    "这个画面真好看",
  ])
    assert(!candidate(text), text);
});
test("configured model chooses arbitrary paths with no screenshot or desktop capability", async () => {
  let body;
  const result = await plan(route, "在屏幕上画一座拱桥", state, {
    request: async (_, options) => {
      body = JSON.parse(options.body);
      return call("screen_ink", {
        requests: [{ action: "paths", strokes: paths }],
      });
    },
  });
  assert.equal(result.drawing.action, "paths");
  assert(
    validScene({
      revision: 0,
      width: 1200,
      height: 800,
      strokes: result.drawing.strokes,
    }),
  );
  assert.deepEqual(
    body.tools.map((t) => t.function.name),
    ["screen_ink", "ask_user"],
  );
  assert.equal(body.max_tokens, 4096);
  assert.equal(body.messages.length, 2);
  assert.equal(
    JSON.parse(body.messages[1].content).request,
    "在屏幕上画一座拱桥",
  );
  assert(!JSON.stringify(body).includes("image_url"));
});

test("an unknown template repairs to original paths without replacing the requested subject", async () => {
  const posts = [];
  const result = await plan(route, "在屏幕上画一只凤凰", state, {
    request: async (_, options) => {
      const body = JSON.parse(options.body);
      posts.push(body);
      return call("screen_ink", {
        requests: [
          posts.length === 1
            ? { action: "art", kind: "phoenix" }
            : { action: "paths", label: "凤凰", strokes: paths },
        ],
      });
    },
  });
  assert.equal(posts.length, 2);
  assert.match(
    posts[1].messages.at(-1).content,
    /unlisted subject use action paths/,
  );
  assert.equal(result.drawing.label, "凤凰");
  assert.equal(result.drawing.action, "paths");
  assert.equal(
    JSON.parse(posts[1].messages[1].content).request,
    "在屏幕上画一只凤凰",
  );
});
test("ambiguity is returned as a pending question, with full clarification available on the next call", async () => {
  const question = {
    question: "是写在当前屏幕上吗？",
    options: ["屏幕", "取消"],
  };
  const result = await plan(route, "写一个名字", state, {
    request: async () => call("ask_user", question),
  });
  assert.deepEqual(result, { question });
  const exchanges = [
    {
      question: question.question,
      options: question.options,
      answer: "在屏幕上写张三",
    },
  ];
  const next = await plan(route, "写一个名字", state, {
    exchanges,
    request: async (_, options) => {
      assert.deepEqual(
        JSON.parse(JSON.parse(options.body).messages[1].content).clarification,
        exchanges,
      );
      return call("screen_ink", {
        requests: [{ action: "art", kind: "letters", text: "张三" }],
      });
    },
  });
  assert.equal(next.drawing.text, "张三");
});
test("a prose-only response gets one bounded repair, never a fabricated drawing", async () => {
  let count = 0;
  await assert.rejects(
    plan(route, "画一只鲸鱼", state, {
      request: async () => {
        count++;
        return Response.json({
          choices: [
            {
              message: { role: "assistant", content: "已画好了" },
              finish_reason: "stop",
            },
          ],
        });
      },
    }),
    /did not call/,
  );
  assert.equal(count, 2);
});
test("late model results are rejected after cancellation", async () => {
  const controller = new AbortController();
  await assert.rejects(
    plan(route, "画鲸鱼", state, {
      signal: controller.signal,
      request: async () => {
        controller.abort();
        return call("screen_ink", {
          requests: [{ action: "paths", strokes: paths }],
        });
      },
    }),
    { name: "AbortError" },
  );
});
test("custom strokes reject malformed, excessive or executable geometry atomically", () => {
  for (const bad of [
    {
      ...paths[0],
      path: [
        { op: "M", points: [-1, 0] },
        { op: "L", points: [1, 1] },
      ],
    },
    {
      ...paths[0],
      path: [
        { op: "M", points: [10, 10] },
        { op: "C", points: [10, 10] },
      ],
    },
    { ...paths[0], path: "<svg onload=alert(1)>" },
    { ...paths[0], width: 100 },
    { ...paths[0], durationMs: 0 },
    { ...paths[0], script: "click()" },
  ])
    assert.throws(
      () =>
        intent({
          requests: [
            { action: "art", kind: "tree" },
            { action: "paths", strokes: [bad] },
          ],
        }),
      /Unsupported/,
    );
  assert.throws(
    () =>
      intent({
        requests: [{ action: "paths", strokes: Array(65).fill(paths[0]) }],
      }),
    /Unsupported/,
  );
  assert.equal(retentionSeconds(), 30);
  assert.equal(retentionSeconds(10), 10);
  assert.equal(retentionSeconds(0), 0);
});

test("shared text chat exposes the drawing tool even with screen sharing off", async () => {
  const drawings = [];
  const client = new OpenAIResponses(
    "fixture",
    {
      model: "fixture",
      visionEnabled: false,
      arm() {},
      status() {},
      done() {},
      fail: assert.fail,
      frame: assert.fail,
      act: assert.fail,
      screenInkToken: () => 11,
      screenInkState: () => state,
      screenInk: (value, signal, token) => {
        assert.equal(token, 11);
        assert.equal(signal.aborted, false);
        drawings.push(value);
        return {
          applied: true,
          message: "Drawing on screen, one stroke at a time…",
        };
      },
    },
    async (_, options) => {
      const body = JSON.parse(options.body);
      assert.deepEqual(
        body.tools.map((t) => t.name),
        ["screen_ink"],
      );
      assert.match(body.instructions, /general drawing skill/);
      assert(!JSON.stringify(body.input).includes("input_image"));
      return Response.json({
        status: "completed",
        output: [
          {
            type: "function_call",
            call_id: "draw",
            name: "screen_ink",
            arguments: JSON.stringify({
              requests: [{ action: "paths", strokes: paths }],
            }),
          },
        ],
      });
    },
  );
  await client.ask("给我留个独特的桌面装饰");
  assert.equal(drawings.length, 1);
  client.close();
});

// Exercise the actual request adapters, not just a provider-name assertion.
// These are deterministic protocol fixtures, not live provider benchmarks.
for (const host of [
  "direct",
  "qwen",
  "openai",
  "gemini",
  "gateway",
  "compatible",
  "ollama",
]) {
  test(`drawing skill and Pilot preserve the configured ${host} route`, async () => {
    const { resolveVision, presets } = require("../app/pilot/routes");
    const { DeepSeekTransport, query } = require("../app/deepseek");
    const selected = resolveVision({
      host,
      model:
        presets[host].models[0] ||
        (host === "ollama" ? "qwen3-vl:2b-instruct" : "fixture"),
      ...(host === "compatible" && { base: "https://example.test/v1" }),
    });
    const payload = { requests: [{ action: "paths", strokes: paths }] };
    const request = async (url, options) => {
      if (url.endsWith("/api/show"))
        return Response.json({ capabilities: ["vision", "tools"] });
      assert.equal(url, selected.base + "/chat/completions");
      assert.equal(
        options.headers.Authorization,
        host === "ollama" ? undefined : "Bearer fixture",
      );
      const body = JSON.parse(options.body);
      assert.equal(body.model, selected.model);
      const tool = body.tools.find((t) => t.function.name === "screen_ink");
      assert(tool);
      assert.equal(tool.function.strict, undefined);
      assert(
        tool.function.parameters.properties.requests.items.properties.action.enum.includes(
          "paths",
        ),
      );
      assert(!body.response_format);
      assert(!JSON.stringify(body.messages).includes("image_url"));
      if (host === "qwen") assert.equal(body.enable_thinking, false);
      return call("screen_ink", payload);
    };
    const result = await plan(
      { ...selected, key: "fixture" },
      "画一座拱桥",
      state,
      { request },
    );
    assert.equal(result.drawing.action, "paths");
    const signal = new AbortController().signal;
    const plain = await query(
      "fixture",
      "给桌面添些装饰",
      signal,
      request,
      false,
      null,
      selected,
      state,
    );
    assert.equal(plain.ink.action, "paths");
    const wire = new DeepSeekTransport(
      "fixture",
      request,
      false,
      null,
      selected,
    );
    const response = await wire.send(
      {
        model: selected.model,
        instructions: "Draw only when requested",
        allowInk: true,
        inkOnly: true,
      },
      [],
      () => [{ role: "user", content: "画一座拱桥" }],
      signal,
      {},
    );
    assert.equal(response.output[0].name, "screen_ink");
    assert.equal(
      intent(JSON.parse(response.output[0].arguments)).action,
      "paths",
    );
  });
}

for (const Client of [
  require("../app/vercel").CustomGateway,
  require("../app/vercel").Vercel,
  require("../app/openrouter").OpenRouter,
]) {
  test(`${Client.name} shares drawing dispatch and respects guest denial`, async () => {
    for (const owner of [true, false]) {
      const drawings = [],
        errors = [];
      const client = new Client(
        "fixture",
        {
          baseUrl: "https://example.test/v1",
          model: "fixture",
          preferences: "",
          arm() {},
          status() {},
          done() {},
          cancel() {},
          frame: async () => "data:image/jpeg;base64,AA==",
          act: assert.fail,
          error: (value) => errors.push(value),
          allowScreenInk: () => owner,
          screenInkToken: () => 11,
          screenInkState: () => state,
          screenInk: (value, signal, token) => {
            assert.equal(token, 11);
            assert.equal(signal.aborted, false);
            drawings.push(value);
            return "Screen annotations cleared";
          },
        },
        async (_, options) => {
          const body = JSON.parse(options.body);
          assert.equal(
            body.tools.some((t) => t.function.name === "screen_ink"),
            owner,
          );
          return call("screen_ink", { requests: [{ action: "clear" }] });
        },
      );
      await client.ask("清除屏幕涂鸦");
      assert.equal(drawings.length, owner ? 1 : 0);
      assert.equal(errors.length, owner ? 0 : 1);
      client.close();
    }
  });
}

test("drawing result boundaries unwrap truthful messages and never stringify arbitrary objects", () => {
  const { resultMessage, intent } = require("../app/screen-ink-tool");
  assert.equal(
    resultMessage({ applied: false }),
    "Understood · No screen drawing was changed.",
  );
  assert.equal(
    resultMessage({ applied: true, message: "已绘制。" }),
    "已绘制。",
  );
  for (const value of [null, {}, [], { message: { text: "bad" } }, 1])
    assert.throws(() => resultMessage(value), /Invalid screen drawing result/);
  assert.equal(
    intent({
      requests: [{ action: "letters", kind: "letters", text: "ANYDIVE" }],
    }).action,
    "art",
  );
  assert.throws(() =>
    intent({ requests: [{ action: "letters", kind: "tree" }] }),
  );
});

test("two model drawing calls are validated and combined atomically instead of discarding the second object", async () => {
  const drawing = await plan(route, "画一颗心和一棵树", state, {
    request: async () =>
      Response.json({
        choices: [
          {
            message: {
              tool_calls: ["heart", "tree"].map((kind, i) => ({
                id: `ink-${i}`,
                type: "function",
                function: {
                  name: "screen_ink",
                  arguments: JSON.stringify({
                    requests: [{ action: "art", kind }],
                  }),
                },
              })),
            },
          },
        ],
      }),
  });
  assert.equal(drawing.drawing.action, "batch");
  assert.deepEqual(
    drawing.drawing.requests.map((r) => r.kind),
    ["heart", "tree"],
  );
  assert.deepEqual(
    intent({
      requests: [
        {
          action: "art",
          kind: "heart",
          position: "right-of-object",
          anchor: "1:0",
        },
      ],
    }),
    {
      action: "art",
      kind: "heart",
      position: "right-of-object",
      anchor: "1:0",
    },
  );
});
