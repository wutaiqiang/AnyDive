const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DeepSeekTransport } = require("../app/deepseek");
const { planBatch } = require("../app/pilot/dsl");

test("typed and legacy replies share execution input while exact recent receipts precede the fresh checkpoint", async () => {
  const requests = [];
  const replies = [
    {
      actions: [{ action: "hotkey", key: "cmd+f", deletion: null }],
      expect: "查找框出现",
      target: "",
    },
    { commands: 'type "中国"' },
    { actions: [{ action: "done", text: "完成" }], expect: "", target: "" },
  ];
  const wire = new DeepSeekTransport("fixture", async (_, init) => {
    requests.push(JSON.parse(init.body));
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "c" + requests.length,
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify(replies[requests.length - 1]),
                },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    });
  });
  const base = {
    model: "test",
    desktopProtocol: "typed",
    instructions: "Fixed rules",
    max_output_tokens: 500,
  };
  const signal = new AbortController().signal;
  let input = [];
  for (let i = 0; i < 3; i++) {
    const r = await wire.send(
      base,
      input,
      () => [{ role: "user", content: "Fresh screen " + i }],
      signal,
      { taskId: 1, revision: 1 },
    );
    assert.equal(
      planBatch(r.output[0].input).steps[0].action,
      ["hotkey", "type", "done"][i],
    );
    input = [
      {
        type: "custom_tool_call_output",
        call_id: r.output[0].call_id,
        output: '{"verified":true}',
      },
    ];
  }
  assert(requests[0].tools[0].function.parameters.properties.actions);
  assert.equal(
    requests[0].messages[0].content,
    requests[2].messages[0].content,
  );
  assert.deepEqual(
    requests.map((r) => r.messages.length),
    [2, 4, 6],
  );
  assert.deepEqual(
    requests[2].messages.map((m) => m.role),
    ["system", "assistant", "tool", "assistant", "tool", "user"],
  );
  assert.equal(requests[2].messages.at(-1).content, "Fresh screen 2");
  wire.close();
  assert.equal(wire.history.rows.length, 0);
});

test("typed mode never dispatches partial command text; explicit legacy mode retains its streaming adapter", () => {
  const wire = new DeepSeekTransport("fixture", async () => {});
  let fed = 0;
  const stream = {
    prefix: "",
    feed() {
      fed++;
    },
  };
  wire.feed(
    {
      id: "c",
      function: {
        name: "desktop",
        arguments: '{"commands":"scroll 300\\n","actions":[',
      },
    },
    stream,
    {},
    performance.now(),
    undefined,
    true,
  );
  assert.equal(fed, 0);
  wire.feed(
    {
      id: "c",
      function: { name: "desktop", arguments: '{"commands":"scroll 300\\n"}' },
    },
    stream,
    {},
    performance.now(),
  );
  assert.equal(fed, 1);
});

test("legacy streaming never executes a valid prefix of a mixed or invalid envelope", () => {
  const wire = new DeepSeekTransport("fixture", async () => {});
  const received = [];
  const stream = { prefix: "", feed: (_, value) => received.push(value) };
  for (const args of [
    '{"commands":"scroll 300\\n',
    '{"commands":"scroll 300\\n","actions":[{"action":"clear"}]}',
    '{"commands":"scroll 300\\ntype unquoted"}',
  ])
    wire.feed(
      { id: "one", function: { name: "desktop", arguments: args } },
      stream,
      {},
      performance.now(),
    );
  assert.deepEqual(received, []);
  wire.feed(
    {
      id: "one",
      function: {
        name: "desktop",
        arguments: JSON.stringify({
          commands: "scroll 300\n",
          expect: "页面下移",
        }),
      },
    },
    stream,
    {},
    performance.now(),
  );
  assert.match(received[0], /^expect "页面下移"\nscroll 300/);
});

test("a rejected typed batch retains its exact call and real correction receipt", async () => {
  const requests = [];
  const wire = new DeepSeekTransport("fixture", async (_, init) => {
    requests.push(JSON.parse(init.body));
    const args =
      requests.length === 1
        ? { actions: [], expect: "搜索框", target: "Safari" }
        : {
            actions: [{ action: "type", text: "中国" }],
            expect: "查询已填入",
            target: "搜索框",
          };
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "c" + requests.length,
                type: "function",
                function: { name: "desktop", arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
    });
  });
  const base = {
    model: "test",
    desktopProtocol: "typed",
    instructions: "Fixed rules",
  };
  const signal = new AbortController().signal;
  let rejected;
  try {
    await wire.send(
      base,
      [],
      () => [{ role: "user", content: "Search field focused" }],
      signal,
      { taskId: 1 },
    );
  } catch (error) {
    rejected = error;
  }
  assert.equal(rejected.toolCallId, "c1");
  const receipt = "No effects executed. " + rejected.message;
  const reply = await wire.send(
    base,
    [
      {
        type: "function_call_output",
        call_id: rejected.toolCallId,
        output: receipt,
      },
    ],
    () => [{ role: "user", content: "Search field still empty" }],
    signal,
    { taskId: 1 },
  );
  assert.deepEqual(
    requests[1].messages.map((m) => m.role),
    ["system", "assistant", "tool", "user"],
  );
  assert.deepEqual(
    JSON.parse(requests[1].messages[1].tool_calls[0].function.arguments)
      .actions,
    [],
  );
  assert.equal(requests[1].messages[2].content, receipt);
  assert.equal(planBatch(reply.output[0].input).steps[0].text, "中国");
});

test("Responses wrapped tools keep legacy defaults and require explicit typed opt-in", () => {
  const { Transport } = require("../app/pilot/transport");
  const wire = new Transport("fixture");
  wire.wrapped = true;
  const base = {
    model: "test",
    instructions: "Stable prefix",
    desktopProtocol: "legacy",
  };
  const legacy = wire.requestOptions(base);
  assert(legacy.tools[0].parameters.properties.commands);
  assert.equal(legacy.desktopProtocol, undefined);
  const typed = wire.requestOptions({ ...base, desktopProtocol: "typed" });
  assert(typed.tools[0].parameters.properties.actions);
  assert(typed.instructions.startsWith(base.instructions));
  assert.equal(typed.desktopProtocol, undefined);
  wire.wrapped = false;
  assert.equal(
    wire.requestOptions({ ...base, desktopProtocol: "typed" }).tools[0].type,
    "custom",
  );
});

test("DeepSeek wire omits strict in both protocols while retaining their schemas", async () => {
  for (const desktopProtocol of ["legacy", "typed"]) {
    let request;
    const wire = new DeepSeekTransport("fixture", async (_, init) => {
      request = JSON.parse(init.body);
      return Response.json({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  id: "c",
                  type: "function",
                  function: {
                    name: "desktop",
                    arguments: '{"commands":"inspect"}',
                  },
                },
              ],
            },
          },
        ],
      });
    });
    await wire.send(
      { model: "test", instructions: "Fixed rules", desktopProtocol },
      [],
      () => [{ role: "user", content: "Latest checkpoint" }],
      new AbortController().signal,
      { taskId: 1 },
    );
    const desktop = request.tools.find(
      (tool) => tool.function.name === "desktop",
    ).function;
    assert.equal(Object.hasOwn(desktop, "strict"), false);
    assert(
      desktop.parameters.properties[
        desktopProtocol === "typed" ? "actions" : "commands"
      ],
    );
    wire.close();
  }
});
