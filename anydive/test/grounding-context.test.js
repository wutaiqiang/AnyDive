const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  vm = require("node:vm");
const { groundingContext } = require("../app/pilot/grounding-context");
const { createCropAsk } = require("../app/pilot/grounding");

test("actual crop requests distinguish keyboard focus from a reading landmark", async () => {
  let body;
  const ask = createCropAsk(
    {
      host: "qwen",
      base: "https://fixture.test/v1",
      model: "fixture",
      key: "fixture",
    },
    {
      request: async (_, options) => {
        body = JSON.parse(options.body);
        return Response.json({
          choices: [{ message: { content: '{"found":false}' } }],
        });
      },
    },
  );
  await ask({
    crop: "frame",
    index: 1,
    total: 4,
    goal: "Read from the photo onward",
    commands: "click 968,414\npress pagedown",
  });
  const input = JSON.parse(body.messages[1].content[0].text);
  assert.equal(input.context.clickPurpose, "keyboard-navigation");
  assert.equal(input.context.target, undefined);
  assert.match(
    body.messages[0].content,
    /do not invent the click's purpose from the overall goal/,
  );
  assert.doesNotMatch(JSON.stringify(input), /968|414/);
});

test("grounding cache keys track answered choices, not only the unchanged screenshot", () => {
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf("function groundingKey(");
  const end = source.indexOf("const windows =", start);
  const context = vm.createContext({ require });
  vm.runInContext(source.slice(start, end), context);
  const make = (answer) =>
    groundingContext({
      memory: {
        choices: [
          { question: "哪位？", options: ["甲", "乙"], userAnswer: answer },
        ],
        edits: [],
        interactions: [],
      },
    });
  const input = {
    image: "same frame",
    goal: "搜索联系人",
    commands: "click 300,400",
    mode: "refine",
    size: [1000, 1000],
  };
  const key = context.groundingKey;
  assert.equal(
    key({ ...input, taskContext: make("甲") }),
    key({ ...input, taskContext: make("甲") }),
  );
  assert.notEqual(
    key({ ...input, taskContext: make("甲") }),
    key({ ...input, taskContext: make("乙") }),
  );
});
test("actual crop POST includes bounded task choices but not planner click coordinates", async () => {
  const taskContext = groundingContext({
    memory: {
      choices: [
        { question: "哪位？", options: ["甲", "乙"], userAnswer: "乙" },
      ],
      edits: [{ frame: 1, actions: ["type"] }],
    },
  });
  let payload;
  const ask = createCropAsk(
    {
      host: "qwen",
      base: "https://fixture.test/v1",
      model: "fixture",
      key: "fixture",
    },
    {
      request: async (_, options) => {
        payload = JSON.parse(
          JSON.parse(options.body).messages[1].content[0].text,
        );
        return Response.json({
          choices: [{ message: { content: '{"found":false}' } }],
        });
      },
    },
  );
  await ask({
    crop: "data:image/jpeg;base64,AA",
    index: 1,
    total: 2,
    goal: "搜索联系人",
    commands: "click 381,327",
    taskContext,
  });
  assert.deepEqual(payload.taskContext.choices[0], {
    question: "哪位？",
    options: ["甲", "乙"],
    answer: "乙",
  });
  assert.doesNotMatch(JSON.stringify(payload), /381|327/);
  assert.match(payload.taskContext.policy, /not the original search step/);
});

test("grounding sees bounded scoped step progress, not executable history or another Goal", () => {
  const memory = {
    executionCycle: {
      goalId: 7,
      scope: "desktop",
      rows: Array.from({ length: 7 }, (_, i) => ({
        frame: i,
        observedFrame: i + 1,
        revision: 2,
        status: i === 6 ? "not-achieved" : "verified",
        expectation: "The contact search results are visible",
        evidence: "The requested contact is listed",
        signature: "SECRET",
        actions: ["click 320,232", 'type "PRIVATE"'],
      })),
    },
  };
  const goal = {
    id: 7,
    scope: "desktop",
    revision: 3,
    objective: "Share the paper",
    latestInstruction: "Continue",
  };
  const context = groundingContext({ memory, goal });
  assert.equal(context.progress.length, 4);
  assert.equal(context.progress.at(-1).status, "not-achieved");
  assert.equal(context.unmetStep.frame, 7);
  assert.match(context.unmetStep.policy, /dependent edit\/send/);
  assert.doesNotMatch(JSON.stringify(context), /SECRET|PRIVATE|320,232/);
  assert.equal(
    groundingContext({ memory, goal: { ...goal, id: 8 } }).progress,
    undefined,
  );
  assert.equal(
    groundingContext({ memory, goal: { ...goal, id: 8 } }).unmetStep,
    undefined,
  );
  assert.equal(
    groundingContext({ memory, goal: { ...goal, scope: "call:guest" } })
      .progress,
    undefined,
  );
});

test("crop request receives the immediate target and expectation, not click coordinates or pasted text", async () => {
  let payload;
  const ask = createCropAsk(
    {
      host: "qwen",
      base: "https://fixture.test/v1",
      model: "fixture",
      key: "fixture",
    },
    {
      request: async (_, options) => {
        payload = JSON.parse(
          JSON.parse(options.body).messages[1].content[0].text,
        );
        return Response.json({
          choices: [{ message: { content: '{"found":false}' } }],
        });
      },
    },
  );
  await ask({
    crop: "frame",
    index: 1,
    total: 4,
    goal: "Share a paper via chat",
    commands:
      'expect "WeChat contact search results are visible"\ntarget "WeChat global search field, not the composer"\nclick 320,232\nhotkey cmd+v\ninspect',
  });
  assert.equal(
    payload.context.target,
    "WeChat global search field, not the composer",
  );
  assert.match(payload.context.expectation, /contact search/);
  assert.equal(payload.context.clickPurpose, "edit-field");
  assert.deepEqual(payload.context.afterClick, ["hotkey cmd+v", "inspect"]);
  assert.doesNotMatch(JSON.stringify(payload), /320|232/);
});

test("speculative speech has semantic goal context before a Goal id exists", () => {
  assert.equal(
    groundingContext({ goal: { objective: "Click save" } }).objective,
    "Click save",
  );
});

test("eyes receive newer steering alongside older choices and verified unaffected progress", () => {
  const memory = {
    choices: [{ question: "收件人？", userAnswer: "甲" }],
    steering: [
      { revision: 2, afterFrame: 3, text: "改成乙" },
      { revision: 3, afterFrame: 4, text: "还是甲" },
    ],
    executionCycle: {
      goalId: 7,
      scope: "desktop",
      rows: [
        {
          status: "verified",
          expectation: "article link copied",
          frame: 2,
          observedFrame: 3,
        },
      ],
    },
  };
  const state = groundingContext({
    goal: {
      id: 7,
      scope: "desktop",
      objective: "分享文章",
      latestInstruction: "还是甲",
    },
    memory,
  });
  assert.equal(state.latestInstruction, "还是甲");
  assert.equal(state.steering.at(-1).text, "还是甲");
  assert.equal(state.choices[0].answer, "甲");
  assert.equal(state.progress[0].status, "verified");
  assert.match(
    state.policy,
    /Later admitted steering overrides conflicting earlier answered choices/,
  );
  state.steering[1].text = "changed";
  assert.equal(memory.steering[1].text, "还是甲");
});
