const test = require("node:test");
const assert = require("node:assert/strict");
const { review } = require("../app/pilot/navigation-review");
test("legacy navigation review preserves the local expected destination instead of demanding article detail", async () => {
  let payload;
  const result = await review(
    { host: "ollama", base: "http://localhost:11434/v1", model: "fixture" },
    {
      text: "Find several news items, then send their links",
      label: "Technology category tab",
      expectation: "Technology category list is visible",
      image: "after",
      request: async (_, options) => {
        payload = JSON.parse(options.body);
        return Response.json({
          choices: [{ message: { content: '{"outcome":"opened"}' } }],
        });
      },
    },
  );
  assert.equal(result, "opened");
  const context = JSON.parse(payload.messages[1].content[0].text);
  assert.equal(context.expectation, "Technology category list is visible");
  assert.equal(context.targetLabel, "Technology category tab");
  assert.match(
    payload.messages[0].content,
    /not completion of the entire request/,
  );
  assert.match(payload.messages[0].content, /NOT that any list exists/);
});
test("navigation observer rejects tool-bearing success and cannot authorize input", async () => {
  for (const extra of [
    { tool_calls: [{}] },
    { function_call: { name: "desktop" } },
    {},
  ]) {
    const pending = review(
      { host: "ollama", base: "http://localhost:11434/v1", model: "fixture" },
      {
        text: "打开新闻",
        label: "目标新闻",
        image: "frame",
        request: async () =>
          Response.json({
            choices: [
              { message: { content: '{"outcome":"opened"}', ...extra } },
            ],
          }),
      },
    );
    if (extra.function_call) await assert.rejects(pending, /invalid response/);
    else
      assert.equal(
        await pending,
        Object.keys(extra).length ? "uncertain" : "opened",
      );
  }
});
