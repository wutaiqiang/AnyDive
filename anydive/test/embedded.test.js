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

test("DeepSeek DSML markup and bare desktop JSON are recovered as calls", () => {
  const dsml =
    '{"commands":"hotkey cmd+t\\ntype \\"https://www.youtube.com\\"\\npress enter\\nobserve 1500","focusedApp":"Microsoft Edge"}</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
  assert.deepEqual(embeddedCall(dsml), {
    name: "desktop",
    args: {
      commands:
        'hotkey cmd+t\ntype "https://www.youtube.com"\npress enter\nobserve 1500',
      focusedApp: "Microsoft Edge",
    },
    rest: "",
  });
  assert.deepEqual(embeddedCall('{"commands":"click 676,545,observe 300"}'), {
    name: "desktop",
    args: { commands: "click 676,545,observe 300" },
    rest: "",
  });
  assert.deepEqual(
    embeddedCall('先看这里 <｜｜DSML｜｜ calls>{"commands":"scroll 200"}'),
    { name: "desktop", args: { commands: "scroll 200" }, rest: "先看这里" },
  );
  assert.equal(looksLikeMarkup("｜｜DSML｜｜"), true);
  assert.equal(looksLikeMarkup('{"commands":"click 1,2"}'), true);
  assert.equal(looksLikeMarkup("普通回答"), false);
});
