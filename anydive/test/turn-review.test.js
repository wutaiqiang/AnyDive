const test = require("node:test"),
  assert = require("node:assert/strict");
const { review } = require("../app/turn-review");
const route = {
  host: "qwen",
  base: "https://fixture.test/v1",
  model: "fixture",
  key: "fixture",
};
const response = (content) =>
  Response.json({ choices: [{ message: { content } }] });
test("review operation is scoped to action only and retains goal corrections", async () => {
  for (const operation of ["new", "modify", "continue"]) {
    assert.deepEqual(
      await review(
        route,
        "在微信里搜",
        { goal: "发送先前的链接", status: "paused" },
        {
          request: async () =>
            response(
              JSON.stringify({ mode: "action", operation, question: "" }),
            ),
        },
      ),
      { mode: "action", operation },
    );
  }
  for (const result of [
    { mode: "answer", operation: "modify", question: "" },
    { mode: "action", operation: "cancel", question: "" },
  ])
    await assert.rejects(
      review(
        route,
        "告诉我打开了几个网页",
        {},
        { request: async () => response(JSON.stringify(result)) },
      ),
      /Invalid turn review/,
    );
});
test("semantic route is text-only, bounded, schema checked and cancellable", async () => {
  let body;
  const result = await review(
    route,
    "下滑啊你不是要下滑吗",
    {},
    {
      request: async (_, options) => {
        body = JSON.parse(options.body);
        return response('{"mode":"action","question":""}');
      },
    },
  );
  assert.equal(result.mode, "action");
  assert.equal(body.max_tokens, 220);
  assert(!body.tools);
  assert(!JSON.stringify(body).includes("image_url"));
  for (const content of [
    '{"mode":"action","question":"click anyway"}',
    '{"mode":"owner","question":""}',
    "null",
  ])
    await assert.rejects(
      review(route, "不要下滑", {}, { request: async () => response(content) }),
    );
  const c = new AbortController();
  await assert.rejects(
    review(
      route,
      "下滑",
      {},
      {
        signal: c.signal,
        request: async () => {
          c.abort();
          return response('{"mode":"action","question":""}');
        },
      },
    ),
    { name: "AbortError" },
  );
});
