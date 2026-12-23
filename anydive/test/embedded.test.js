const test = require("node:test");
const assert = require("node:assert/strict");
const { embeddedCall, looksLikeMarkup } = require("../app/pilot/embedded");

test("a tool call written as text is parsed back into a call", () => {
  const text =
    '<tool_result>{"name":"desktop","parameters":{"commands":"scroll 200"}}</tool_result>';
  assert.deepEqual(embeddedCall(text), {
    name: "desktop",
    args: { commands: "scroll 200" },
    rest: "",
  });
  assert.deepEqual(
    embeddedCall(
      '我先滚动。<tool_call>{"name":"desktop","arguments":"{\\"commands\\":\\"click 10,20\\"}"}</tool_call>',
    ),
    { name: "desktop", args: { commands: "click 10,20" }, rest: "我先滚动。" },
  );
  assert.equal(embeddedCall("plain answer"), null);
  assert.equal(embeddedCall("<tool_result>{bad json}</tool_result>"), null);
  assert.equal(
    embeddedCall(
      '<tool_result>{"name":"unknown","parameters":{}}</tool_result>',
    ),
    null,
  );
});

test("streaming markup is never treated as narration", () => {
  assert(looksLikeMarkup("<"));
  assert(looksLikeMarkup("  <tool_result>{"));
  assert(looksLikeMarkup("好的 <tool_call>"));
  assert(!looksLikeMarkup("好的，我看看"));
});
