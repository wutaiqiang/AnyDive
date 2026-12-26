const test = require("node:test"),
  assert = require("node:assert/strict");
const { review } = require("../app/pilot/scroll-review");
const route = {
  host: "ollama",
  base: "http://localhost:11434/v1",
  model: "fixture",
};
const context = {
  before: "data:image/jpeg;base64,AQ==",
  after: "data:image/jpeg;base64,Ag==",
  dy: 300,
  point: { x: 300, y: 480 },
  signal: new AbortController().signal,
};
test("ambiguous scroll uses only its ordered frame pair and a strict read-only outcome", async () => {
  let calls = 0;
  for (const message of [
    { content: '{"outcome":"moved"}' },
    { content: '{"outcome":"uncertain"}' },
    { content: '{"outcome":"unchanged"}' },
    { content: '{"outcome":"moved","commands":["scroll"]}' },
    { content: '{"outcome":"moved"}', tool_calls: [{}] },
    { content: "not json" },
  ]) {
    const outcome = await review(route, {
      ...context,
      request: async (_, options) => {
        calls++;
        const body = JSON.parse(options.body);
        assert.equal(body.tools, undefined);
        assert.equal(body.response_format, undefined);
        assert.equal(body.max_tokens, 160);
        assert.match(body.messages[0].content, /SAME document\/pane/);
        assert.match(body.messages[0].content, /different page/);
        const parts = body.messages[1].content;
        assert.equal(parts[1].image_url.url, context.before);
        assert.equal(parts[2].image_url.url, context.after);
        assert.match(parts[0].text, /content moves upward/);
        return Response.json({ choices: [{ message }] });
      },
    });
    const expected =
      message.content === '{"outcome":"moved"}' && !message.tool_calls
        ? "moved"
        : message.content === '{"outcome":"unchanged"}'
          ? "unchanged"
          : "uncertain";
    assert.equal(outcome, expected);
  }
  assert.equal(calls, 6);
  assert.equal(await review(route, { ...context, before: null }), "uncertain");
  assert.equal(await review(route, { ...context, dy: NaN }), "uncertain");
});

test("abort during scroll review cannot be converted to a late success", async () => {
  const c = new AbortController();
  await assert.rejects(
    review(route, {
      ...context,
      signal: c.signal,
      request: async () => {
        c.abort();
        return Response.json({
          choices: [{ message: { content: '{"outcome":"moved"}' } }],
        });
      },
    }),
    { name: "AbortError" },
  );
});
