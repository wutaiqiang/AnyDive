const test = require("node:test");
const assert = require("node:assert/strict");
const { intent, tool } = require("../app/screen-ink-tool");
const { alphabet, artwork } = require("../app/ink-art");
const { Transport } = require("../app/pilot/transport");
const { DeepSeekTransport } = require("../app/deepseek");
const { embeddedCall } = require("../app/pilot/embedded");
test("a clear+rewrite batch is rejected with actionable contract repair, never silently executed", () => {
  let error;
  try {
    intent({
      requests: [
        { action: "clear" },
        { action: "art", kind: "letters", text: "2027年元旦快乐" },
      ],
    });
  } catch (e) {
    error = e;
  }
  assert(error);
  assert.match(error.recovery, /art/);
  assert.match(error.recovery, /clear/);
  assert.equal(
    intent({
      requests: [{ action: "art", kind: "letters", text: "2027年元旦快乐" }],
    }).text,
    "2027年元旦快乐",
  );
});

test("screen tool renders all English letters, not just the Christmas greeting", () => {
  for (const text of [
    "Merry Christmas",
    "AnyDive",
    "Hello Andy",
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "abcdefghijklmnopqrstuvwxyz",
    "0123456789",
  ]) {
    const request = intent({
      requests: [{ action: "art", kind: "letters", text }],
    });
    assert.equal(request.text, text);
    assert(artwork(request, { width: 1200, height: 800 }).length > 0);
    for (const c of text.replace(/ /g, "")) assert(alphabet[c], c);
  }
  const request = intent({
    requests: [
      { action: "art", kind: "tree" },
      { action: "art", kind: "letters", text: "Merry Christmas" },
    ],
  });
  assert.equal(request.action, "batch");
  assert.equal(request.requests[1].position, "auto-tree");
});
test("screen tool rejects a whole malformed transaction without interpreting scripts or app input", () => {
  for (const requests of [
    [],
    Array(5).fill({ action: "art", kind: "tree" }),
    [{ action: "click", kind: "tree" }],
    [{ action: "art", kind: "letters", text: "A".repeat(33) }],
    [{ action: "art", kind: "letters", text: "<script>" }],
    [{ action: "art", kind: "letters", text: "😅" }],
    [{ action: "art", kind: "tree", commands: "click 100,100" }],
    [{ action: "art", kind: "tree" }, { action: "clear" }],
    [{ action: "clear", text: "delete" }],
    [{ action: "stop", kind: "tree" }],
  ])
    assert.throws(() => intent({ requests }), /Unsupported screen annotation/);
  assert.deepEqual(intent({ requests: [{ action: "clear", kind: "tree" }] }), {
    action: "clear",
    kind: "tree",
  });
});
test("Responses ink-only capability never exposes desktop/settings tools or internal flags", () => {
  const wire = new Transport("test");
  const sent = wire.requestOptions({
    allowInk: true,
    inkOnly: true,
    allowAssistant: true,
    allowQuestions: true,
  });
  assert.deepEqual(
    sent.tools.map((t) => t.name),
    [tool.name],
  );
  for (const key of ["allowInk", "inkOnly", "allowAssistant", "allowQuestions"])
    assert.equal(sent[key], undefined);
  assert.equal(
    wire.requestOptions({ allowInk: true, tool_choice: "none" }).tools,
    undefined,
  );
});
test("DeepSeek and Qwen chat envelopes carry the drawing tool in camera-only turns", async () => {
  for (const host of ["direct", "qwen"]) {
    let sent;
    const args = {
      requests: [{ action: "art", kind: "letters", text: "AnyDive" }],
    };
    const wire = new DeepSeekTransport(
      "test",
      async (_url, opts) => {
        sent = JSON.parse(opts.body);
        return Response.json({
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "ink-1",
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
    const result = await wire.send(
      {
        model: "test",
        instructions: "Draw explicitly requested overlays only.",
        allowInk: true,
        inkOnly: true,
      },
      null,
      () => [{ role: "user", content: "在屏幕上给我写 AnyDive，像手写一样" }],
      new AbortController().signal,
      {},
      () => {},
    );
    assert.deepEqual(
      sent.tools.map((t) => t.function.name),
      [tool.name],
    );
    assert(!sent.messages[0].content.includes("only one desktop tool"));
    assert.equal(result.output[0].name, tool.name);
    assert.deepEqual(JSON.parse(result.output[0].arguments), args);
    assert.equal(sent.allowInk, undefined);
    assert.equal(sent.inkOnly, undefined);
  }
});
test("drawing tool markup is recognized without treating ordinary prose as a command", () => {
  const text =
    '<tool_call>{"name":"screen_ink","parameters":{"requests":[{"action":"art","kind":"tree"}]}}</tool_call>';
  assert.equal(embeddedCall(text).name, tool.name);
  assert.equal(embeddedCall("I drew a tree"), null);
});
