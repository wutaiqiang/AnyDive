const test = require("node:test"),
  assert = require("node:assert/strict");
const { review } = require("../app/turn-review");
const route = {
  host: "qwen",
  base: "https://fixture.test/v1",
  model: "fixture",
  key: "fixture",
};
const response = (content) =>
  Response.json({ choices: [{ message: { content } }] });
test("the existing semantic route can request investigation instead of freezing an interrogative on the current page", async () => {
  for (const host of ["qwen", "deepseek"]) {
    let prompt;
    const result = await review(
      { ...route, host },
      "这位学者引用最高的论文是哪篇？",
      { conversation: { previousTurns: [{ request: "看看林明的主页" }] } },
      {
        request: async (_url, options) => {
          const body = JSON.parse(options.body);
          prompt = body.messages[0].content;
          assert(!body.tools, "the router cannot itself operate the desktop");
          return response('{"mode":"action","operation":"new","question":""}');
        },
      },
    );
    assert.deepEqual(result, { mode: "action", operation: "new" });
    assert.match(prompt, /delegated lookup\/verification/);
    assert.match(prompt, /If existing evidence suffices/);
    assert.match(prompt, /hypothetical\/capability question/);
    assert.match(prompt, /does not authorize sending, purchasing, deleting/);
  }
});
test("drawing-only capability is a semantic scheduling hint, not a general action shortcut", async () => {
  const result = await review(
    route,
    "嗯我说的是在屏幕上画一朵花，再写 Welcome",
    {},
    {
      request: async (_, options) => {
        const prompt = JSON.parse(options.body).messages[0].content;
        assert.match(prompt, /ENTIRE requested effect/);
        assert.match(prompt, /mixed app tasks/);
        assert.match(prompt, /EXISTING screen\/camera objects/);
        return response(
          '{"mode":"action","operation":"new","question":"","capability":"screen-ink"}',
        );
      },
    },
  );
  assert.deepEqual(result, {
    mode: "action",
    operation: "new",
    capability: "screen-ink",
  });
  for (const patch of [
    { mode: "answer" },
    { capability: "desktop" },
    { missing: "reference" },
    { completion: { kind: "scroll", direction: "down", amount: "one" } },
  ])
    await assert.rejects(
      review(
        route,
        "在网页上输入文字",
        {},
        {
          request: async () =>
            response(
              JSON.stringify({
                mode: "action",
                question: "",
                capability: "screen-ink",
                ...patch,
              }),
            ),
        },
      ),
      /Invalid turn review/,
    );
});
test("review operation is scoped to action only and retains goal corrections", async () => {
  for (const operation of ["new", "modify", "continue"]) {
    assert.deepEqual(
      await review(
        route,
        "在微信里搜",
        { goal: "发送先前的链接", status: "paused" },
        {
          request: async () =>
            response(
              JSON.stringify({ mode: "action", operation, question: "" }),
            ),
        },
      ),
      { mode: "action", operation },
    );
  }
  for (const result of [
    { mode: "answer", operation: "modify", question: "" },
    { mode: "action", operation: "cancel", question: "" },
  ])
    await assert.rejects(
      review(
        route,
        "告诉我打开了几个网页",
        {},
        { request: async () => response(JSON.stringify(result)) },
      ),
      /Invalid turn review/,
    );
});
test("semantic route is text-only, bounded, schema checked and cancellable", async () => {
  let body;
  const result = await review(
    route,
    "下滑啊你不是要下滑吗",
    {},
    {
      request: async (_, options) => {
        body = JSON.parse(options.body);
        return response('{"mode":"action","question":""}');
      },
    },
  );
  assert.equal(result.mode, "action");
  assert.equal(body.max_tokens, 220);
  assert(!body.tools);
  assert(!JSON.stringify(body).includes("image_url"));
  for (const content of [
    '{"mode":"action","question":"click anyway"}',
    '{"mode":"owner","question":""}',
    "null",
  ])
    await assert.rejects(
      review(route, "不要下滑", {}, { request: async () => response(content) }),
    );
  const c = new AbortController();
  await assert.rejects(
    review(
      route,
      "下滑",
      {},
      {
        signal: c.signal,
        request: async () => {
          c.abort();
          return response('{"mode":"action","question":""}');
        },
      },
    ),
    { name: "AbortError" },
  );
});

test("missing referents are deferred to the visual planner, not asked by the text-only router", async () => {
  // Replay the actual failure shape, including older providers without a
  // missing-kind field. No regex or replacement of the original pronoun.
  for (const missing of [undefined, "reference"]) {
    const result = await review(
      route,
      "他引用最高的论文是哪一篇",
      {},
      {
        request: async () =>
          response(
            JSON.stringify({
              mode: "clarify",
              question: "请问“他”指的是哪位学者？",
              ...(missing && { missing }),
            }),
          ),
      },
    );
    assert.deepEqual(result, {
      mode: "answer",
      ...(missing && { missing }),
    });
  }
});

test("authored content can still be clarified without inventing a previous drawing or recipient", async () => {
  const result = await review(
    route,
    "帮我发一条消息",
    {},
    {
      request: async () =>
        response(
          JSON.stringify({
            mode: "clarify",
            missing: "authored-content",
            question: "要发送什么内容？",
          }),
        ),
    },
  );
  assert.deepEqual(result, {
    mode: "clarify",
    question: { question: "要发送什么内容？", options: [] },
  });
  for (const value of [
    { mode: "answer", missing: "authored-content", question: "" },
    { mode: "clarify", missing: "permission", question: "允许吗？" },
  ])
    await assert.rejects(
      review(
        route,
        "发送",
        {},
        {
          request: async () => response(JSON.stringify(value)),
        },
      ),
      /Invalid turn review/,
    );
});

test("intent survives reference uncertainty, while readiness never grants permissions", async () => {
  for (const mode of ["action", "answer"])
    for (const clarification of [false, true]) {
      const value = {
        mode: clarification ? "clarify" : mode,
        missing: "reference",
        question: clarification ? "哪个目标？" : "",
        ...(clarification && { intent: mode }),
        ...(mode === "action" && { operation: "modify" }),
      };
      const result = await review(
        route,
        "点开它",
        {},
        {
          request: async () => response(JSON.stringify(value)),
        },
      );
      assert.deepEqual(result, {
        mode,
        missing: "reference",
        ...(mode === "action" && { operation: "modify" }),
      });
    }
  for (const value of [
    {
      mode: "clarify",
      missing: "reference",
      intent: "owner",
      question: "哪个？",
    },
    {
      mode: "clarify",
      missing: "authored-content",
      intent: "action",
      question: "写什么？",
    },
    {
      mode: "clarify",
      missing: "reference",
      intent: "answer",
      operation: "new",
      question: "哪位？",
    },
    { mode: "action", missing: "reference", intent: "action", question: "" },
  ])
    await assert.rejects(
      review(
        route,
        "点开它",
        {},
        {
          request: async () => response(JSON.stringify(value)),
        },
      ),
      /Invalid turn review/,
    );
});

test("standalone playback uses a desired state contract, never a success certificate", async () => {
  for (const state of ["paused", "playing"]) {
    const completion = { kind: "media", state };
    const result = await review(
      route,
      "嗯 暂停播放 这个视频",
      {},
      {
        request: async (_, options) => {
          assert.match(
            JSON.parse(options.body).messages[0].content,
            /obsolete pause instruction/,
          );
          return response(
            JSON.stringify({
              mode: "action",
              operation: "new",
              question: "",
              completion,
            }),
          );
        },
      },
    );
    assert.deepEqual(result.completion, completion);
  }
  for (const completion of [
    { kind: "media", state: "paused", done: true },
    { kind: "media", state: "unknown" },
    { kind: "media", state: "paused", direction: "down" },
  ])
    await assert.rejects(
      review(
        route,
        "暂停视频",
        {},
        {
          request: async () =>
            response(
              JSON.stringify({ mode: "action", question: "", completion }),
            ),
        },
      ),
      /Invalid turn review/,
    );
});

test("semantic scheduling quotes only the admitted task and explicitly distinguishes return from queue", async () => {
  for (const operation of ["stack", "queue"]) {
    const result = {
      mode: "action",
      operation,
      question: "",
      task: "打开邮件",
      ...(operation === "stack" && { resumeParent: true }),
    };
    let body;
    const value = await review(
      route,
      "先完成这个，再打开邮件，之后回来继续",
      {
        goal: "当前任务",
        status: "active",
      },
      {
        request: async (_, opts) => {
          body = JSON.parse(opts.body);
          return response(JSON.stringify(result));
        },
      },
    );
    assert.equal(value.operation, operation);
    assert.equal(value.task, "打开邮件");
    assert.equal(value.resumeParent, operation === "stack" ? true : undefined);
    assert.equal(body.max_tokens, 220);
    assert.match(body.messages[0].content, /preserving unaffected progress/);
    assert.match(body.messages[0].content, /exact contiguous quotation/);
  }
});

test("schedule validation rejects history tasks, missing authority context and extra capabilities", async () => {
  const valid = {
    mode: "action",
    operation: "stack",
    task: "打开邮件",
    resumeParent: true,
    question: "",
  };
  const context = { goal: "准备草稿", status: "paused" };
  for (const [patch, ctx] of [
    [{ task: "发送邮件" }, context],
    [{ task: "" }, context],
    [{ task: "x".repeat(501) }, context],
    [{ resumeParent: "true" }, context],
    [{ resumeParent: undefined }, context],
    [{ capability: "screen-ink" }, context],
    [{ missing: "reference" }, context],
    [
      { completion: { kind: "scroll", direction: "down", amount: "one" } },
      context,
    ],
    [{ operation: "queue" }, context],
    [{ operation: "modify" }, context],
    [{ mode: "answer" }, context],
    [{ mode: "clarify", missing: "reference", intent: "action" }, context],
    [{}, { goal: "old task", status: "completed" }],
    [{}, { status: "active" }],
  ])
    await assert.rejects(
      review(route, "先打开邮件，然后回来", ctx, {
        request: async () => response(JSON.stringify({ ...valid, ...patch })),
      }),
      /Invalid turn review/,
    );
});

test("long live-task quotations have bounded extra output room, without raising the ordinary route budget", async () => {
  const task = "请记录" + "说明".repeat(100);
  await review(
    route,
    task + "，等当前任务完成之后再做",
    { goal: "当前任务", status: "paused" },
    {
      request: async (_, opts) => {
        assert.equal(JSON.parse(opts.body).max_tokens, 800);
        return response(
          JSON.stringify({
            mode: "action",
            operation: "queue",
            question: "",
            task,
          }),
        );
      },
    },
  );
});
