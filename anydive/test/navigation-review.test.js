const test = require("node:test");
const assert = require("node:assert/strict");
const { review } = require("../app/pilot/navigation-review");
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
