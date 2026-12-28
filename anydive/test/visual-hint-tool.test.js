const test = require("node:test");
const assert = require("node:assert/strict");
const { tool, intent, resultMessage } = require("../app/visual-hint-tool");
const { Transport } = require("../app/pilot/transport");
const { DeepSeekTransport } = require("../app/deepseek");
const { embeddedCall, looksLikeMarkup } = require("../app/pilot/embedded");
const { CAMERA_TTL_MS, cameraTTL } = require("../app/visual-hint");
const args = {
  target: "画面左边这个人的头发",
  source: "camera",
  shape: "circle",
};

test("marker tool accepts semantic targets, not desktop commands or guessed coordinates", () => {
  assert.deepEqual(intent(args), args);
  assert.deepEqual(intent({ ...args, source: "auto" }), {
    target: args.target,
    shape: "circle",
  });
  for (const bad of [
    null,
    [],
    {},
    { ...args, source: "webcam" },
    { ...args, shape: "click" },
    { ...args, box: [1, 2, 3, 4] },
    { ...args, commands: "click 1,2" },
    { ...args, target: "" },
    { ...args, target: "x".repeat(161) },
    { ...args, target: "a\nb" },
  ])
    assert.throws(() => intent(bad), /Invalid visual marker/);
  assert.match(
    resultMessage({ shown: true, source: "camera" }),
    /short-lived marker/,
  );
  assert.match(resultMessage({ shown: false }), /No box/);
});

test("snapshot marker lifetime is bounded even if an old caller sends five seconds", () => {
  assert.equal(CAMERA_TTL_MS, 2500);
  for (const ttl of [undefined, NaN, Infinity, 0, -1, 5000, 1e9])
    assert.equal(cameraTTL(ttl), 2500);
  assert.equal(cameraTTL(2000), 2000);
});

test("Responses display-only turns expose markers and clarification, never desktop or settings tools", () => {
  const wire = new Transport("test");
  const sent = wire.requestOptions({
    allowLocate: true,
    inkOnly: true,
    allowAssistant: true,
    allowQuestions: true,
  });
  assert.deepEqual(
    sent.tools.map((t) => t.name),
    [tool.name, "ask_user"],
  );
  for (const key of [
    "allowLocate",
    "inkOnly",
    "allowAssistant",
    "allowQuestions",
  ])
    assert.equal(sent[key], undefined);
  assert.equal(
    wire.requestOptions({ allowLocate: true, tool_choice: "none" }).tools,
    undefined,
  );
  assert.deepEqual(
    wire.requestOptions({ inkOnly: true, allowQuestions: true }).tools,
    [],
  );
});

for (const host of ["direct", "qwen"]) {
  test(`${host} chat transport carries semantic video markers through the same protocol`, async () => {
    let sent;
    const wire = new DeepSeekTransport(
      "test",
      async (_, opts) => {
        sent = JSON.parse(opts.body);
        return Response.json({
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "hint-1",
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
    const response = await wire.send(
      {
        model: "test",
        instructions: "Mark explicitly requested objects only.",
        allowLocate: true,
        allowQuestions: true,
        inkOnly: true,
      },
      [],
      () => [{ role: "user", content: "把左边这位的头发圈一下" }],
      new AbortController().signal,
      {},
      () => {},
    );
    assert.deepEqual(
      sent.tools.map((t) => t.function.name),
      [tool.name, "ask_user"],
    );
    assert(!sent.messages[0].content.includes("only one desktop tool"));
    assert.equal(response.output[0].name, tool.name);
    assert.deepEqual(JSON.parse(response.output[0].arguments), args);
    assert.equal(sent.allowLocate, undefined);
  });
}

test("embedded marker calls are parsed, and never spoken as tool markup", () => {
  for (const text of [
    JSON.stringify({ name: tool.name, parameters: args }),
    `<tool_call>${JSON.stringify({ name: tool.name, parameters: args })}</tool_call>`,
  ]) {
    assert.equal(embeddedCall(text).name, tool.name);
    assert.deepEqual(embeddedCall(text).args, args);
    assert.equal(looksLikeMarkup(text), true);
  }
  assert.equal(embeddedCall("You can circle my hair"), null);
});

test("visual intent distinguishes guidance/comparison/verification without authorizing input", () => {
  for (const purpose of ["guide", "compare", "verify", "locate"])
    assert.deepEqual(intent({ ...args, purpose }), { ...args, purpose });
  assert.throws(() => intent({ ...args, purpose: "click" }));
  const prompt = require("../app/visual-hint-tool").instructions;
  for (const example of ["从哪边打开", "这个盖子套哪个笔", "是这里吗"])
    assert(prompt.includes(example));
  assert.match(prompt, /does NOT prove/);
  assert.match(prompt, /bug reports/);
});
