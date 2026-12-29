const test = require("node:test");
const assert = require("node:assert/strict");
const { ChatTransport } = require("../app/windows/chat");
const { DeepSeekTransport } = require("../app/deepseek");
const { review } = require("../app/pilot/step-review");

for (const strict of [false, true]) {
  for (const profile of [
    {},
    {
      allowInk: true,
      allowLocate: true,
      allowObservation: true,
      allowQuestions: true,
    },
    { inkOnly: true, allowInk: true },
    { localOnly: true, allowAssistant: true },
    { tool_choice: "none", memoryOnly: true },
  ]) {
    test(`prefill shares task rules/schema without expanding capabilities: strict=${strict} ${JSON.stringify(profile)}`, async () => {
      const sent = [];
      const request = async (_, init) => {
        sent.push(JSON.parse(init.body));
        return Response.json({
          choices: [{ message: { content: "ready" }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 100,
            prompt_cache_hit_tokens: 0,
            completion_tokens: 1,
          },
        });
      };
      const wire = strict
        ? new DeepSeekTransport("fixture", request)
        : new ChatTransport("http://localhost:23456/v1", "fixture", request);
      const base = {
        instructions: "Stable policy",
        model: "fixture",
        ...profile,
      };
      const checkpoint = (frame) => () => [
        {
          role: "user",
          content: [
            { type: "input_text", text: "current context" },
            { type: "input_image", image_url: frame },
          ],
        },
      ];
      const signal = new AbortController().signal;
      const warm = await wire.prefill(base, checkpoint("warm-frame"), signal);
      await wire.send(base, [], checkpoint("NEW-frame"), signal, { taskId: 7 });
      assert.equal(sent.length, 2);
      assert.deepEqual(sent[0].messages[0], sent[1].messages[0]);
      assert.deepEqual(sent[0].tools, sent[1].tools);
      assert.equal(sent[0].max_tokens, 1);
      assert.equal(sent[0].stream, false);
      assert.equal(sent[1].messages[1].content[1].image_url.url, "NEW-frame");
      assert.equal(
        warm.usage.input_tokens_details.cached_tokens,
        0,
        "prefix equality does not imply a provider cache hit",
      );
      const tools = (sent[0].tools || []).map((t) => t.function.name);
      if (profile.inkOnly || profile.localOnly || profile.memoryOnly)
        assert(!tools.includes("desktop"));
      if (profile.memoryOnly) assert.deepEqual(tools, []);
      if (
        strict &&
        !profile.inkOnly &&
        !profile.localOnly &&
        !profile.memoryOnly
      )
        assert(
          sent[0].tools.find((t) => t.function.name === "desktop").function
            .parameters.properties.observation,
        );
    });
  }
}
test("the action eye keeps a stable rule prefix with or without optional same-frame detail", async () => {
  const requests = [];
  for (const detail of [false, true]) {
    await review(
      { host: "ollama", base: "http://localhost:23456/v1", model: "fixture" },
      {
        step: { id: 2, observedFrame: 5 },
        before: "BEFORE",
        after: "AFTER",
        ...(detail && {
          attention: {
            frame: 5,
            stepId: 2,
            image: "DETAIL",
            region: { x: 1, y: 2, w: 300, h: 200 },
          },
        }),
        transport: async (_, options) => {
          requests.push(JSON.parse(options.body));
          return Response.json({
            choices: [
              { message: { content: '{"outcome":"uncertain","evidence":""}' } },
            ],
          });
        },
      },
    );
  }
  assert.equal(
    requests[0].messages[0].content,
    requests[1].messages[0].content,
  );
  assert.deepEqual(
    requests.map(
      (r) => r.messages[1].content.filter((c) => c.type === "image_url").length,
    ),
    [2, 3],
  );
});
