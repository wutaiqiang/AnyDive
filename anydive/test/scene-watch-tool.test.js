const test = require("node:test");
const assert = require("node:assert/strict");
const { intent, tool } = require("../app/scene-watch-tool");
const { Transport } = require("../app/pilot/transport");
const { DeepSeekTransport } = require("../app/deepseek");
const args = {
  action: "start",
  mode: "rps",
  objective: "两只手是两位选手，每轮只报胜负。",
};

test("scene subscription accepts bounded semantic goals, not coordinates or desktop commands", () => {
  assert.deepEqual(intent(args), args);
  for (const bad of [
    { ...args, source: "screen" },
    { ...args, mode: "mouse" },
    { ...args, objective: "" },
    { ...args, action: "click" },
    { ...args, commands: "click 2,3" },
  ])
    assert.throws(() => intent(bad));
  assert.equal(
    intent({ action: "stop", mode: "scene", objective: "" }).action,
    "stop",
  );
});

test("Responses camera subscription does not grant desktop/settings authority", () => {
  const wire = new Transport("test");
  const sent = wire.requestOptions({
    inkOnly: true,
    allowObservation: true,
    allowQuestions: true,
    allowAssistant: true,
  });
  assert.deepEqual(
    sent.tools.map((t) => t.name),
    ["scene_watch", "ask_user"],
  );
  assert.equal(sent.allowObservation, undefined);
  assert.equal(
    wire.requestOptions({ allowObservation: true, tool_choice: "none" }).tools,
    undefined,
  );
});

for (const host of ["deepseek", "qwen"]) {
  test(`${host} serializes and parses camera subscriptions through the actual Chat transport`, async () => {
    let sent;
    const wire = new DeepSeekTransport(
      "fixture",
      async (_url, options) => {
        sent = JSON.parse(options.body);
        return Response.json({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "watch-1",
                    type: "function",
                    function: {
                      name: tool.name,
                      arguments: JSON.stringify(args),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        });
      },
      false,
      null,
      { host, base: "https://example.test/v1", model: "test" },
    );
    const r = await wire.send(
      {
        model: "test",
        instructions: "test",
        inkOnly: true,
        allowObservation: true,
      },
      [],
      () => [{ role: "user", content: "我两只手玩剪刀石头布，你告诉我谁赢了" }],
      new AbortController().signal,
      {},
      () => {},
    );
    assert.deepEqual(
      sent.tools.map((t) => t.function.name),
      ["scene_watch"],
    );
    assert.equal(r.output[0].name, "scene_watch");
    assert.deepEqual(JSON.parse(r.output[0].arguments), args);
  });
}

test("marker preference is not tied to one named game", () => {
  assert.equal(
    intent({
      action: "start",
      mode: "scene",
      objective: "标出每次举起的物品",
      feedback: "marker",
    }).feedback,
    "marker",
  );
});
