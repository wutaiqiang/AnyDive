const test = require("node:test");
const assert = require("node:assert/strict");
const { requested } = require("../app/screen-ink-admission");
const route = {
  host: "qwen",
  base: "https://fixture.test/v1",
  model: "fixture",
  key: "fixture",
};
const drawing = { action: "art", kind: "letters", text: "字幕测试" };
const response = (content) =>
  Response.json({ choices: [{ message: { role: "assistant", content } }] });
test("model-proposed ink uses a text-only semantic admission, not caption keyword matching", async () => {
  let body;
  const allow = await requested(
    route,
    "真牛逼你还能在屏幕上显示字幕",
    drawing,
    { revision: 0 },
    {
      request: async (_, opts) => {
        body = JSON.parse(opts.body);
        return response('{"requested":false}');
      },
    },
  );
  assert.equal(allow, false);
  const prompt = JSON.parse(body.messages[1].content);
  assert.equal(prompt.latestRequest, "真牛逼你还能在屏幕上显示字幕");
  assert.equal(prompt.proposed[0].text, "字幕测试");
  assert.doesNotMatch(JSON.stringify(body), /image_url/);
  assert.match(body.messages[0].content, /Praise, observations/);
});
test("explicit drawings may pass; unavailable route, invented fields and late authorization cannot draw", async () => {
  assert.equal(await requested(null, "画树", drawing, {}), false);
  for (const content of [
    "null",
    '{"requested":"true"}',
    '{"requested":true,"extra":1}',
  ])
    assert.equal(
      await requested(
        route,
        "画树",
        drawing,
        {},
        { request: async () => response(content) },
      ),
      false,
    );
  assert.equal(
    await requested(
      route,
      "在屏幕上写字幕测试",
      drawing,
      {},
      { request: async () => response('{"requested":true}') },
    ),
    true,
  );
  const c = new AbortController();
  await assert.rejects(
    requested(
      route,
      "画树",
      drawing,
      {},
      {
        signal: c.signal,
        request: async () => {
          c.abort();
          return response('{"requested":true}');
        },
      },
    ),
    { name: "AbortError" },
  );
});
test("caption praise does not match local art commands or force an action retry", () => {
  const i = require("../app/interaction"),
    s = require("../app/screen-ink"),
    skill = require("../app/screen-ink-skill");
  for (const text of [
    "屏幕上显示字幕挺牛",
    "真牛逼你还能在屏幕上显示字幕",
    "我只是说你能在屏幕上显示字幕",
  ]) {
    assert.equal(s.command(text), null);
    assert.equal(i.artCommand(text), null);
    assert.equal(skill.candidate(text), false);
    assert.equal(i.actionRequest(text), false);
  }
});
