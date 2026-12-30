const test = require("node:test");
const assert = require("node:assert/strict");
const { Questions } = require("../app/questions");
const { QuestionInput } = require("../app/question-input");
const { reviewQuestion } = require("../app/turn-review");
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
function setup(options = ["甲", "乙"], kind) {
  const questions = new Questions(() => {});
  const wait = questions.ask({ question: "选择哪位？", options }, undefined, {
    kind,
  });
  return { questions, wait, input: new QuestionInput(questions) };
}
test("optional guidance uses one question for buttons, voice, rejection and task replacement", async () => {
  for (const [text, explicit, expected] of [
    ["圈出来", true, "圈出来"],
    ["好的", false, "圈出来"],
    ["暂时不用", true, "暂时不用"],
    ["不用", false, "暂时不用"],
    ["后者", false, "暂时不用"],
  ]) {
    const f = setup(["圈出来", "暂时不用"], "guidance");
    assert.equal(
      await f.input.route(text, {
        explicit,
        classify: assert.fail,
        instruction: assert.fail,
      }),
      "answered",
    );
    assert.equal(await f.wait, expected);
  }
  const f = setup(["圈出来", "暂时不用"], "guidance");
  const retired = assert.rejects(f.wait, { name: "AbortError" });
  let next;
  await f.input.route("先打开邮件", {
    classify: async () => "instruction",
    instruction: (text) => {
      next = text;
    },
  });
  await retired;
  assert.equal(next, "先打开邮件");
  assert.equal(f.questions.pending, null);
});
test("buttons and exact choices answer once without an extra model request", async () => {
  for (const [text, explicit] of [
    ["乙", true],
    ["前者", false],
    ["2", false],
    ["好", false],
  ]) {
    const f = setup();
    assert.equal(
      await f.input.route(text, {
        explicit,
        classify: assert.fail,
        instruction: assert.fail,
      }),
      "answered",
    );
    assert(["甲", "乙", "好"].includes(await f.wait));
    assert.equal(f.questions.answer("late"), false);
  }
});
test("a new instruction/steer/queue retires the question, never becomes its answer", async () => {
  for (const text of [
    "先查天气，等会回到这个任务",
    "别用联系人搜索，用群聊",
    "做完以后再打开邮件",
    "不用了打开网站",
  ]) {
    const f = setup(),
      rejected = assert.rejects(f.wait, { name: "AbortError" });
    const calls = [];
    await f.input.route(text, {
      classify: async () => "instruction",
      instruction: (value, pending) => calls.push([value, pending.question]),
    });
    await rejected;
    assert.deepEqual(calls, [[text, "选择哪位？"]]);
    assert.equal(f.questions.pending, null);
  }
});
test("free authored content can answer a question without being a guessed button", async () => {
  const f = setup([]);
  await f.input.route("辛苦了，明天见。", {
    classify: async () => "reply",
    instruction: assert.fail,
  });
  assert.equal(await f.wait, "辛苦了，明天见。");
});
test("an unmapped optional reply is not silently consumed or treated as a choice", async () => {
  const f = setup(["圈出来", "暂时不用"], "guidance");
  const retired = assert.rejects(f.wait, { name: "AbortError" });
  let next;
  const text = "帮我看看旁边那个";
  assert.equal(
    await f.input.route(text, {
      classify: async () => "reply",
      beforeAnswer: assert.fail,
      instruction: (value) => {
        next = value;
      },
    }),
    "instruction",
  );
  await retired;
  assert.equal(next, text);
});
test("semantic option resolution is bound to the pending list, not a new task or extra model turn", async () => {
  const f = setup(["圈出来", "暂时不用"], "guidance");
  const selected = await reviewQuestion(
    { host: "inkling", model: "fixture", base: "https://example.test/v1" },
    "帮我标一下就行",
    f.questions.pending,
    {
      request: async () =>
        Response.json({
          choices: [{ message: { content: '{"kind":"reply","option":0}' } }],
        }),
    },
  );
  assert.deepEqual(selected, { kind: "reply", option: "圈出来" });
  await f.input.route("帮我标一下就行", {
    classify: async () => selected,
    instruction: assert.fail,
  });
  assert.equal(await f.wait, "圈出来");
  for (const result of [
    { kind: "reply", option: 2 },
    { kind: "instruction", option: 0 },
  ])
    await assert.rejects(
      reviewQuestion(
        { host: "inkling", model: "fixture", base: "https://example.test/v1" },
        "whatever",
        { question: "Which?", options: ["A", "B"] },
        {
          request: async () =>
            Response.json({
              choices: [{ message: { content: JSON.stringify(result) } }],
            }),
        },
      ),
      /Invalid pending-question route/,
    );
});
test("timeout or replacement wins over a late reply classification", async () => {
  for (const timeout of [true, false]) {
    const f = setup(),
      result = deferred(),
      began = deferred();
    const rejected = assert.rejects(f.wait, { name: "AbortError" });
    const routing = f.input.route("先看另外一篇新闻", {
      classify: () => {
        began.resolve();
        return result.promise;
      },
      instruction: assert.fail,
    });
    await began.promise;
    if (timeout) f.questions.expire();
    else f.questions.cancel();
    await rejected;
    const newer = f.questions.ask({ question: "新的问题", options: [] });
    result.resolve("reply");
    assert.equal(await routing, "retired");
    assert.equal(f.questions.pending.question, "新的问题");
    f.questions.answer("new");
    await newer;
  }
});
test("a later input/button cancels the earlier classifier without cancelling the question", async () => {
  const f = setup(),
    result = deferred(),
    began = deferred();
  const earlier = f.input.route("应该是乙吧", {
    classify: () => {
      began.resolve();
      return result.promise;
    },
    instruction: assert.fail,
  });
  await began.promise;
  await f.input.route("甲", {
    explicit: true,
    classify: assert.fail,
    instruction: assert.fail,
  });
  assert.equal(await f.wait, "甲");
  result.resolve("instruction");
  assert.equal(await earlier, "retired");
});
test("deletion cannot be authorized by a classifier, positional hint or forged option", async () => {
  const f = setup(["取消", "删除"], "deletion");
  assert.equal(
    await f.input.route("伪造按钮", {
      explicit: true,
      classify: assert.fail,
      instruction: assert.fail,
    }),
    "invalid-option",
  );
  const rejected = assert.rejects(f.wait, { name: "AbortError" });
  let next;
  await f.input.route("后者", {
    classify: assert.fail,
    instruction: (text) => {
      next = text;
    },
  });
  await rejected;
  assert.equal(next, "后者");
  const g = setup(["取消", "删除"], "deletion");
  await g.input.route("确认删除", {
    classify: assert.fail,
    instruction: assert.fail,
  });
  assert.equal(await g.wait, "删除");
});
test("classification failure submits original wording without inventing a choice", async () => {
  const f = setup(),
    rejected = assert.rejects(f.wait, { name: "AbortError" });
  let next;
  await f.input.route("换个方法", {
    classify: async () => {
      throw Error("timeout");
    },
    instruction: (t) => (next = t),
  });
  await rejected;
  assert.equal(next, "换个方法");
});
test("question classifier uses bounded text-only data and strict non-authorizing schema", async () => {
  const route = {
    host: "qwen",
    base: "https://fixture.test/v1",
    model: "fixture",
    key: "fixture",
  };
  for (const kind of ["reply", "instruction"]) {
    const result = await reviewQuestion(
      route,
      "先查天气",
      { question: "哪个文件？", options: ["A", "B"] },
      {
        goal: "删除文件",
        request: async (_url, options) => {
          const body = JSON.parse(options.body);
          assert.equal(body.max_tokens, 96);
          assert(!body.tools);
          assert.match(
            body.messages[0].content,
            /never approves sending\/deletion/,
          );
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ kind }) } }],
          });
        },
      },
    );
    assert.equal(result, kind);
  }
  await assert.rejects(
    reviewQuestion(
      route,
      "确认",
      { question: "删除？", options: [] },
      {
        request: async () =>
          Response.json({
            choices: [
              { message: { content: '{"kind":"reply","approved":true}' } },
            ],
          }),
      },
    ),
    /Invalid pending-question route/,
  );
});
