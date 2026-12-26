const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  vm = require("node:vm");
const { groundingContext } = require("../app/pilot/grounding-context");
const { createCropAsk } = require("../app/pilot/grounding");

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
