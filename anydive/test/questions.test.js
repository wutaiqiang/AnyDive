const test = require("node:test");
const assert = require("node:assert/strict");
const { Questions, validate } = require("../app/questions");
const question = { question: "保存到哪个文件夹？", options: ["桌面", "下载"] };

test("explicit recovery questions remain visible until answer or owner interruption", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const q = new Questions(() => {}, { timeoutMs: 10, maxWaitMs: 20 });
  const waiting = q.ask(question, undefined, {
    kind: "recovery",
    persistent: true,
  });
  t.mock.timers.tick(1000);
  assert.equal(q.pending.question, question.question);
  assert.equal(q.pending.persistent, true);
  q.answer("桌面");
  assert.equal(await waiting, "桌面");
  const controller = new AbortController();
  const cancelled = q.ask(question, controller.signal, {
    kind: "recovery",
    persistent: true,
  });
  const rejection = assert.rejects(cancelled, { name: "AbortError" });
  controller.abort();
  await rejection;
  assert.equal(q.pending, null);
});

test("omitted choices are a free-text question, not an implicit answer", async () => {
  assert.deepEqual(validate({ question: "你想让我接下来做什么？" }), {
    question: "你想让我接下来做什么？",
    options: [],
  });
  for (const options of [null, undefined, "yes", {}, [false]])
    assert.throws(
      () => validate({ question: "下一步？", options }),
      /Invalid question/,
    );
  const q = new Questions(() => {});
  const waiting = q.ask({ question: "下一步？" });
  assert(q.pending);
  q.answer("打开个人主页");
  assert.equal(await waiting, "打开个人主页");
});

test("spoken questions include choices without reading repeated choices twice", () => {
  const { spoken } = require("../app/questions");
  assert.equal(spoken(question), "保存到哪个文件夹？\n桌面；下载。");
  assert.equal(
    spoken({ ...question, question: "桌面还是下载？" }),
    "桌面还是下载？",
  );
});

test("clarification guidance explicitly covers ASR homophones and repeated misses", () => {
  const { instructions } = require("../app/questions");
  assert.match(instructions, /ASR homophone/);
  assert.match(instructions, /two attempts/);
  assert.match(instructions, /visible candidate labels/);
});

test("plain assistant followups preserve their explanation and ignore quoted or incidental question marks", () => {
  const { fromReply } = require("../app/questions");
  for (const text of [
    "可以在主页筛选年份，也可以去搜索结果页。\n\n你想用哪种方式？",
    "**你希望保存到哪里？**",
    "选 A 还是 B？",
    "我找到了入口。确认打开吗？",
    "是否确认继续？",
    "已找到入口，请确认。",
    "是否打开网易邮箱？",
    "我看到了入口，需要我打开吗？",
    "请回复“确认”继续。",
    "Please confirm before I continue.",
    "你指的是上海创智学院的邵文琪吗？",
    "你是指李佳怡还是李佳艺？",
    "找到两个联系人：李佳怡、李佳艺。请确认是哪一位？",
    "李佳怡还是李佳艺？",
    "I can filter this page or search again.\n\nWhich option would you prefer?",
    "Should I use the author's profile?",
  ])
    assert.deepEqual(fromReply(text), { question: text, options: [] });
  for (const text of [
    "已打开谷歌学术。",
    "What is machine learning?",
    "网页写着：“你想用哪种方式？”",
    "网页写着：确认打开吗？",
    "已点击确认。",
    "> 你想用哪种方式？",
    "```text\n你想用哪种方式？\n```",
    "你想用哪种方式？我已经按原要求完成。",
    "https://example.com/?",
    "为什么需要按年份排序？",
  ])
    assert.equal(fromReply(text), undefined, text);
});

test("a clarification has no default answer and resolves only once", async () => {
  const changes = [];
  const questions = new Questions((value) => changes.push(value));
  let resolved = false;
  const waiting = questions.ask(question).then((text) => {
    resolved = true;
    return text;
  });
  await Promise.resolve();
  assert.equal(resolved, false);
  assert.equal(questions.answer("  "), false);
  assert.equal(questions.pending.question, question.question);
  await assert.rejects(questions.ask(question), /already pending/);
  assert.equal(questions.answer("下载"), true);
  assert.equal(questions.answer("桌面"), false);
  assert.equal(await waiting, "下载");
  assert.equal(changes.at(-1), null);
});

test("each question retires its own speech lifetime synchronously on answer or cancel", async () => {
  const q = new Questions(() => {});
  const first = q.ask(question);
  assert.equal(first.speechSignal.aborted, false);
  q.answer("下载");
  assert.equal(first.speechSignal.aborted, true);
  assert.equal(await first, "下载");
  const second = q.ask({ question: "下一项？", options: [] });
  assert.notEqual(second.speechSignal, first.speechSignal);
  assert.equal(second.speechSignal.aborted, false);
  q.cancel();
  assert.equal(second.speechSignal.aborted, true);
  await assert.rejects(second, { name: "AbortError" });
});

test("cancel and an aborted task cannot resume from a late answer", async () => {
  const questions = new Questions(() => {});
  const controller = new AbortController();
  const waiting = questions.ask(question, controller.signal);
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(questions.answer("下载"), false);
  await assert.rejects(questions.ask(question, controller.signal), {
    name: "AbortError",
  });
  for (const value of [
    null,
    {},
    { question: "", options: [] },
    { question: "x", options: [4] },
    { question: "x", options: Array(5).fill("x") },
  ])
    assert.throws(() => validate(value), /Invalid question/);
});

test("Only Responses uses strict ask_user and it receives no internal flags", async () => {
  const { tool } = require("../app/questions");
  assert.equal(Object.hasOwn(tool, "strict"), false);
  const { Transport } = require("../app/pilot/transport");
  let body;
  const wire = new Transport("test", {
    request: async (_, opts) => {
      body = JSON.parse(opts.body);
      return Response.json({ status: "completed" });
    },
  });
  wire.http = true;
  await wire.send(
    { allowQuestions: true },
    [],
    () => [],
    new AbortController().signal,
    {},
  );
  assert.equal(body.tools[1].strict, true);
  assert.equal(body.tools[1].name, "ask_user");
  assert.equal(body.allowQuestions, undefined);
});

test("DeepSeek can ask a single non-desktop question without running an action stream", async () => {
  const { DeepSeekTransport } = require("../app/deepseek");
  let body;
  const response = {
    choices: [
      {
        message: {
          content: null,
          tool_calls: [
            {
              id: "ask1",
              type: "function",
              function: {
                name: "ask_user",
                arguments: JSON.stringify({
                  question: "哪一篇？",
                  options: ["第一篇", "第二篇"],
                }),
              },
            },
          ],
        },
      },
    ],
  };
  const chat = new DeepSeekTransport("test", async (_, o) => {
    body = JSON.parse(o.body);
    return Response.json(response);
  });
  const send = (allowQuestions) =>
    chat.send(
      { allowQuestions, model: "deepseek-flash", instructions: "prompt" },
      [],
      () => [],
      new AbortController().signal,
      {},
      () => {},
      { feed: assert.fail },
    );
  const r = await send(true);
  assert.deepEqual(
    body.tools.map((t) => t.function.name),
    ["desktop", "ask_user"],
  );
  assert.equal(r.output[0].name, "ask_user");
  assert.equal(r.output[0].input, undefined);
  await assert.rejects(send(false), /Invalid response/);
});

test("unanswered questions expire without inventing an answer and retire only their own speech", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = [];
  const q = new Questions(
    (prompt, state, retired) => events.push({ prompt, state, retired }),
    { timeoutMs: 45000 },
  );
  const first = q.ask(question);
  const rejected = assert.rejects(first, {
    name: "AbortError",
    questionExpired: true,
  });
  t.mock.timers.tick(44999);
  assert(q.pending);
  t.mock.timers.tick(1);
  await rejected;
  assert.equal(q.pending, null);
  assert(first.speechSignal.aborted);
  assert.equal(first.speechSignal.reason, "timeout");
  assert.equal(q.answer("下载"), false);
  assert.equal(events.at(-1).state, "timeout");
  assert.equal(events.at(-1).retired.question, question.question);
  assert(!events.some((event) => event.state === "answered"));
  const next = q.ask({ question: "新的问题？", options: [] });
  q.answer("明确的新回答");
  assert.equal(await next, "明确的新回答");
});

test("admitted activity extends idle waiting but not the absolute lifetime; old callbacks cannot expire a new question", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  const q = new Questions(() => {}, {
    timeoutMs: 20,
    maxWaitMs: 45,
    clock: { now: () => now },
  });
  const wait = q.ask(question);
  const rejected = assert.rejects(wait, { questionExpired: true });
  const old = q.pending;
  now = 15;
  t.mock.timers.tick(15);
  assert(q.touch(old));
  now = 30;
  t.mock.timers.tick(15);
  assert(q.touch(old));
  now = 44;
  t.mock.timers.tick(14);
  assert(q.pending);
  now = 45;
  t.mock.timers.tick(1);
  await rejected;
  const next = q.ask({ question: "新问题？", options: [] });
  assert.equal(q.expire(old), false);
  assert.equal(q.touch(old), false);
  assert.equal(q.pending.question, "新问题？");
  q.answer("回答");
  assert.equal(await next, "回答");
});
