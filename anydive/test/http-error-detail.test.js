const test = require("node:test"),
  assert = require("node:assert/strict");
const { responseErrorFields } = require("../app/model-error");
const { chatCompletions } = require("../app/model-request");
const route = {
  host: "qwen",
  model: "fixture",
  base: "https://fixture.test/v1",
  key: "fixture",
};
test("a delayed HTTP error retains the original response body and safe vendor code without guessing billing", async () => {
  const body = JSON.stringify({
    error: { code: "InvalidParameter", message: "PRIVATE_VENDOR_TEXT" },
  });
  const response = new Response(
    new ReadableStream({
      start(c) {
        setTimeout(() => {
          c.enqueue(Buffer.from(body));
          c.close();
        }, 350);
      },
    }),
    { status: 400 },
  );
  assert.deepEqual(await responseErrorFields(response), {
    providerCode: "InvalidParameter",
  });
  assert.equal(await response.text(), body);
  await assert.rejects(
    chatCompletions(route, {
      messages: [],
      request: async () =>
        Response.json(
          {
            error: { code: "InvalidParameter", message: "PRIVATE_VENDOR_TEXT" },
          },
          { status: 400 },
        ),
    }),
    (error) => {
      assert.equal(error.status, 400);
      assert.match(error.message, /Code: InvalidParameter/);
      assert.doesNotMatch(error.message, /PRIVATE|billing|quota/);
      return true;
    },
  );
});
test("bounded non-JSON bodies are marked once and cancellation does not wait for stalled clones", async () => {
  const details = [];
  await responseErrorFields(
    new Response("<html>gateway failed</html>", { status: 400 }),
    undefined,
    (v) => details.push(v),
  );
  assert.equal(details.length, 1);
  assert.equal(details[0].errorBodyState, "non-json");
  const controller = new AbortController();
  const read = responseErrorFields(
    new Response(new ReadableStream({ start() {} }), { status: 400 }),
    controller.signal,
    (v) => details.push(v),
  );
  controller.abort();
  await read;
  assert.equal(details.length, 2);
  assert.equal(details[1].errorBodyState, "aborted");
});
test("actual Qwen chat transport exposes only safe provider fields", async () => {
  const { ChatTransport } = require("../app/windows/chat");
  const transport = new ChatTransport(
    "https://fixture.test/v1/chat/completions",
    "fixture",
    async () =>
      Response.json(
        { error: { code: "Arrearage", message: "PRIVATE_VENDOR_TEXT" } },
        { status: 400 },
      ),
  );
  transport.label = "Qwen";
  await assert.rejects(
    transport.send(
      { model: "fixture" },
      [],
      () => [],
      new AbortController().signal,
      {},
      () => {},
    ),
    (error) => {
      assert.match(error.message, /Qwen returned 400/);
      assert.match(error.message, /Arrearage/);
      assert.match(error.message, /billing\/quota/);
      assert.doesNotMatch(error.message, /PRIVATE/);
      return true;
    },
  );
});
