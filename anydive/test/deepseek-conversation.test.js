const test = require("node:test");
const assert = require("node:assert/strict");
const { DeepSeek } = require("../app/deepseek");
const { Questions } = require("../app/questions");
const reply = (value) =>
  Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
const callbacks = {
  arm() {},
  status() {},
  cancel() {},
  done() {},
  error: assert.fail,
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("DeepSeek JSON answers containing a direct question wait and retain the original task", async () => {
  const questions = new Questions(() => {});
  const requests = [],
    completed = [];
  const text = "可以在主页筛选，也可以重新搜索。你想用哪种方式？";
  const client = new DeepSeek(
    "test",
    {
      ...callbacks,
      askUser: (value, signal) => questions.ask(value, signal),
      done: (value) => completed.push(value),
    },
    async (_, options) => {
      requests.push(JSON.parse(options.body));
      return reply({ answer: requests.length === 1 ? text : "已完成。" });
    },
  );
  const running = client.ask("整理作者论文");
  await tick();
  assert.equal(questions.pending?.question, text);
  assert.deepEqual(completed, []);
  assert.equal(requests.length, 1);
  questions.answer("重新搜索");
  await running;
  assert.match(JSON.stringify(requests[1].messages), /整理作者论文/);
  assert.equal(requests[1].messages.at(-1).content, "重新搜索");
  assert.deepEqual(completed, ["已完成。"]);
  client.close();
});

test("DeepSeek vision keeps its task while input is held and replans from progress on a fresh screen", async () => {
  const { DeepSeekVision } = require("../app/deepseek");
  const requests = [];
  let release,
    started,
    frames = 0;
  const executing = new Promise((resolve) => {
    started = resolve;
  });
  const client = new DeepSeekVision(
    "test",
    {
      ...callbacks,
      preferences: "",
      frame: async () => "screen-" + ++frames,
      act: async () => {
        started();
        await new Promise((resolve) => {
          release = resolve;
        });
        return JSON.stringify({
          interrupted: true,
          completed: 1,
          instruction:
            "Remaining steps skipped. Inspect the current screen and continue the original task.",
        });
      },
    },
    async (_, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      return Response.json({
        choices: [
          {
            message:
              requests.length === 1
                ? {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "action",
                        type: "function",
                        function: {
                          name: "desktop",
                          arguments: JSON.stringify({
                            steps: [
                              { action: "press", text: "primary+l" },
                              { action: "press", text: "enter" },
                            ],
                          }),
                        },
                      },
                    ],
                  }
                : { role: "assistant", content: "Done" },
          },
        ],
      });
    },
  );
  const running = client.ask("open the requested site");
  await executing;
  assert.equal(requests.length, 1);
  release();
  await running;
  assert.equal(requests.length, 2);
  const next = requests[1].messages;
  assert.match(JSON.stringify(next), /open the requested site/);
  assert.equal(
    JSON.parse(next.find((m) => m.role === "tool").content).completed,
    1,
  );
  assert.equal(next.at(-1).content.at(-1).image_url.url, "screen-2");
  client.close();
});

test("DeepSeek vision resumes a correction with tool results, reasoning fields and a fresh screen", async () => {
  const { DeepSeekVision } = require("../app/deepseek");
  const requests = [],
    actions = [],
    errors = [];
  const questions = new Questions(() => {});
  let frame = 0,
    finishAction;
  const client = new DeepSeekVision(
    "test",
    {
      ...callbacks,
      preferences: "",
      frame: async () => "screen-" + ++frame,
      askUser: (value, signal) => questions.ask(value, signal),
      error: (value) => errors.push(value),
      act: async (steps, _, __, progress) => {
        actions.push(steps);
        Object.assign(progress, { completed: 1, current: 1, partial: 2 });
        await new Promise((resolve) => {
          finishAction = resolve;
        });
        throw new DOMException("interrupted", "AbortError");
      },
    },
    async (_, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      if (requests.length === 3) {
        assert.match(JSON.stringify(body), /原始视觉任务/);
        const calls = body.messages.filter((m) => m.tool_calls);
        assert.equal(calls[0].reasoning_content, "question reasoning");
        assert.equal(calls[1].reasoning_content, "action reasoning");
        const progress = body.messages.find(
          (m) => m.role === "tool" && m.tool_call_id === "action",
        );
        assert.equal(JSON.parse(progress.content).completed, 1);
        assert.equal(
          JSON.parse(progress.content).charactersEnteredInCurrentStep,
          2,
        );
        assert.equal(body.messages.at(-1).content[0].text, "不，改 B");
        assert.equal(
          body.messages.at(-1).content.at(-1).image_url.url,
          "screen-3",
        );
        return Response.json({
          choices: [
            { message: { role: "assistant", content: "已按新选择继续" } },
          ],
        });
      }
      const question = requests.length === 1;
      const delta = {
        role: "assistant",
        reasoning_content: question ? "question reasoning" : "action reasoning",
        tool_calls: [
          {
            index: 0,
            id: question ? "question" : "action",
            type: "function",
            function: {
              name: question ? "ask_user" : "desktop",
              arguments: JSON.stringify(
                question
                  ? { question: "A 还是 B？", options: ["A", "B"] }
                  : {
                      steps: [
                        { action: "wait" },
                        { action: "type", text: "A" },
                      ],
                    },
              ),
            },
          },
        ],
      };
      return new Response(
        "data: " +
          JSON.stringify({ choices: [{ delta }] }) +
          "\n\ndata: " +
          JSON.stringify({
            choices: [{ delta: {}, finish_reason: "tool_calls" }],
          }) +
          "\n\ndata: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
  const pending = client.ask("原始视觉任务");
  await tick();
  assert(questions.pending);
  questions.answer("A");
  await tick();
  assert.equal(typeof finishAction, "function");
  assert(client.speechStarted());
  client.interrupt();
  const correcting = client.ask("不，改 B");
  await tick();
  assert.equal(requests.length, 2);
  finishAction();
  await Promise.all([pending, correcting]);
  assert.equal(requests.length, 3);
  assert.equal(actions.length, 1);
  assert.deepEqual(errors, []);
  client.close();
});

test("DeepSeek really waits for spoken answers and retains the original request across long clarifications", async () => {
  const questions = new Questions(() => {});
  const requests = [],
    actions = [];
  const original = "原任务：" + "长指令".repeat(5500);
  const client = new DeepSeek(
    "test",
    {
      ...callbacks,
      askUser: (value, signal) => questions.ask(value, signal),
      act: (steps) => actions.push(steps),
    },
    async (_, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      assert.equal(body.messages[1].content, original);
      assert.match(body.messages[0].content, /A, no, B/);
      if (requests.length < 3)
        return reply({ question: "选 A 还是 B？", options: ["A", "B"] });
      return reply({ targets: [], steps: [{ action: "type", text: "B" }] });
    },
  );
  const running = client.ask(original);
  await tick();
  assert.equal(requests.length, 1);
  assert.deepEqual(actions, []);
  const first = "A，" + "说明".repeat(5500) + "，不，改 B";
  questions.answer(first);
  await tick();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].messages[3].content, first);
  assert.deepEqual(actions, []);
  questions.answer("就用 B");
  await running;
  assert.equal(requests[2].messages[5].content, "就用 B");
  assert.deepEqual(actions, [[{ action: "type", text: "B" }]]);
  client.close();
});

test("a correction after answering interrupts execution and replans with progress, without replaying the original task", async () => {
  const questions = new Questions(() => {});
  const requests = [],
    actions = [];
  let finishAction;
  const client = new DeepSeek(
    "test",
    {
      ...callbacks,
      askUser: (value, signal) => questions.ask(value, signal),
      act: async (steps, _, metrics) => {
        actions.push(steps);
        metrics.execution = { completed: 1, current: 1, partial: 3 };
        await new Promise((resolve) => {
          finishAction = resolve;
        });
        throw new DOMException("interrupted", "AbortError");
      },
    },
    async (_, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      if (requests.length === 1)
        return reply({ question: "选 A 还是 B？", options: ["A", "B"] });
      if (requests.length === 2)
        return reply({
          targets: [],
          steps: [{ action: "wait" }, { action: "type", text: "AAA" }],
        });
      assert.equal(body.messages[1].content, "帮我完成原任务");
      assert.equal(body.messages.at(-1).content, "不，改成 B");
      const status = body.messages.find(
        (m) =>
          m.role === "system" &&
          m.content.startsWith("Local execution status:"),
      );
      assert.match(status.content, /"completed":1/);
      assert.match(status.content, /"uncertainStep":1/);
      assert.match(status.content, /"charactersEnteredInCurrentStep":3/);
      return reply({ question: "已输入三个字，要替换成 B 吗？", options: [] });
    },
  );
  const running = client.ask("帮我完成原任务");
  const aborted = assert.rejects(running, { name: "AbortError" });
  await tick();
  questions.answer("A");
  await tick();
  assert.equal(typeof finishAction, "function");
  assert(client.speechStarted());
  client.interrupt();
  const correcting = client.ask("不，改成 B");
  const cancelled = assert.rejects(correcting, { name: "AbortError" });
  await tick();
  assert.equal(requests.length, 2); // native action must finish settling first
  finishAction();
  await aborted;
  await tick();
  assert.equal(requests.length, 3);
  assert.equal(actions.length, 1);
  assert.match(questions.pending.question, /替换/);
  client.close();
  await cancelled;
});

test("a late answer after cancellation never resumes DeepSeek", async () => {
  const questions = new Questions(() => {});
  let requests = 0;
  const client = new DeepSeek(
    "test",
    {
      ...callbacks,
      askUser: (value, signal) => questions.ask(value, signal),
      act: assert.fail,
    },
    async () => {
      requests++;
      return reply({ question: "A 或 B？", options: ["A", "B"] });
    },
  );
  const pending = client.ask("任务");
  const aborted = assert.rejects(pending, { name: "AbortError" });
  await tick();
  client.interrupt();
  await aborted;
  assert.equal(questions.answer("B"), false);
  assert.equal(requests, 1);
  client.close();
});
