const test = require("node:test");
const assert = require("node:assert/strict");
const { requested } = require("../app/screen-ink-admission");
test("existing news annotation redirects semantic intent, never freehand coordinates", async () => {
  const { review } = require("../app/screen-ink-admission");
  const location = {
    target: "巴西养老院失火的新闻",
    source: "screen",
    shape: "box",
  };
  const result = await review(
    route,
    "有没有巴西的新闻？有的话圈出来",
    { action: "paths" },
    {},
    {
      request: async (_, options) => {
        assert.match(
          JSON.parse(options.body).messages[0].content,
          /NOT free drawing/,
        );
        return response(JSON.stringify({ requested: false, location }));
      },
    },
  );
  assert.deepEqual(result, { requested: false, location });
  for (const patch of [
    { requested: true },
    { question: "点击吗？" },
    { location: { ...location, x: 40 } },
    { location: { ...location, source: "anywhere" } },
  ])
    assert.deepEqual(
      await review(
        route,
        "圈出新闻",
        { action: "paths" },
        {},
        {
          request: async () =>
            response(JSON.stringify({ requested: false, location, ...patch })),
        },
      ),
      { requested: false },
    );
});
const route = {
  host: "qwen",
  base: "https://fixture.test/v1",
  model: "fixture",
  key: "fixture",
};
const drawing = { action: "art", kind: "letters", text: "字幕测试" };
const response = (content) =>
  Response.json({ choices: [{ message: { role: "assistant", content } }] });

test("custom drawing admission carries the proposed subject, not just anonymous paths", async () => {
  const result = await requested(
    route,
    "在屏幕上画一只凤凰",
    {
      action: "paths",
      label: "凤凰",
      strokes: [{}, {}],
    },
    {},
    {
      request: async (_, options) => {
        const proposed = JSON.parse(
          JSON.parse(options.body).messages[1].content,
        ).proposed[0];
        assert.equal(proposed.label, "凤凰");
        assert.equal(proposed.strokeCount, 2);
        return response('{"requested":true}');
      },
    },
  );
  assert.equal(result, true);
});

test("drawing planner and admission share spoken-repair semantics without deleting raw evidence", async () => {
  const text = "在圣诞树上面写一个，在圣诞树下面写一个 Merry Christmas";
  const proposed = {
    action: "art",
    kind: "letters",
    text: "Merry Christmas",
    position: "below-object",
    anchor: "6:0",
  };
  const state = {
    revision: 11,
    pieces: [{ id: "6:0", kind: "tree", complete: true }],
  };
  const instructions = require("../app/screen-ink-tool").correctionInstructions;
  const ink = require("../app/screen-ink-tool");
  assert(ink.instructions.includes(instructions));
  assert(ink.plannerInstructions.includes(instructions));
  assert(ink.plannerInstructions.length < ink.instructions.length / 2);
  assert.match(ink.plannerInstructions, /visual_hint/);
  assert.match(instructions, /self-correction/);
  assert.match(instructions, /Preserve two separately completed requests/);
  const accepted = await requested(route, text, proposed, state, {
    request: async (_, options) => {
      const body = JSON.parse(options.body);
      assert(body.messages[0].content.includes(instructions));
      const input = JSON.parse(body.messages[1].content);
      assert.equal(
        input.latestRequest,
        text,
        "no keyword rewrite invents an intent",
      );
      assert.equal(input.proposed[0].position, "below-object");
      assert.equal(input.existing.pieces[0].id, "6:0");
      return response('{"requested":true}');
    },
  });
  assert.equal(accepted, true);
});

test("legacy tree-relative position with an explicit live id normalizes without guessing an anchor", () => {
  const { intent } = require("../app/screen-ink-tool");
  for (const where of ["above", "below"]) {
    const value = intent({
      requests: [
        {
          action: "art",
          kind: "letters",
          text: "Hello",
          position: where + "-tree",
          anchor: "6:0",
          strokes: [],
        },
      ],
    });
    assert.equal(value.position, where + "-object");
    assert.equal(value.anchor, "6:0");
    assert.equal(value.text, "Hello");
  }
});
test("a short correction answer keeps question/options after the old lettering has expired", async () => {
  let user;
  const yes = await requested(
    route,
    "哦不对是2027年",
    { action: "art", kind: "letters", text: "2027年元旦快乐" },
    { revision: 6, pieces: [] },
    {
      clarifications: [
        {
          question: "改写屏幕文字还是更正日期？",
          options: ["改写屏幕文字", "更正日期"],
          userAnswer: "前者",
        },
      ],
      request: async (_, options) => {
        user = JSON.parse(JSON.parse(options.body).messages[1].content);
        return response('{"requested":true}');
      },
    },
  );
  assert.equal(yes, true);
  assert.equal(user.latestRequest, "哦不对是2027年");
  assert.deepEqual(user.clarifications, [
    {
      question: "改写屏幕文字还是更正日期？",
      options: ["改写屏幕文字", "更正日期"],
      answer: "前者",
    },
  ]);
});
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

test("unfinished writing cannot reuse a tree; semantic corrections can ask once or admit exact lettering", async () => {
  const { review } = require("../app/screen-ink-admission");
  const incomplete = await review(
    route,
    "这个圣诞树 在屏幕上写一个",
    drawing,
    {},
    { request: assert.fail },
  );
  assert.equal(incomplete.requested, false);
  assert(incomplete.question);
  const clarify = await review(
    route,
    "写几个字",
    drawing,
    {},
    {
      request: async () =>
        response('{"requested":false,"question":"写什么内容？"}'),
    },
  );
  assert.equal(clarify.question, "写什么内容？");
  assert.equal(require("../app/pilot/turn-policy").incomplete("画树"), false);
  const correction = await review(
    route,
    "对 应该是叫喜迎2027年吧",
    { ...drawing, text: "喜迎2027年" },
    { pieces: [drawing] },
    {
      request: async () => response('{"requested":true}'),
    },
  );
  assert.equal(correction.requested, true);
});

test("correction admission binds one live lettering piece and revision; unknown or ambiguous targets cannot erase", async () => {
  const { review } = require("../app/screen-ink-admission");
  const state = {
    revision: 4,
    pieces: [
      { id: "1:0", kind: "tree" },
      { id: "1:1", kind: "letters", text: "any dad" },
    ],
  };
  for (const target of ["1:1", "1:0", "expired", 1]) {
    const result = await review(
      route,
      "而是any die就是ANYDIVE对就是你现在识别的这个",
      { action: "art", kind: "letters", text: "ANYDIVE" },
      state,
      {
        request: async () =>
          response(JSON.stringify({ requested: true, replaceTarget: target })),
      },
    );
    assert.equal(result.requested, target === "1:1");
    if (result.requested)
      assert.deepEqual(result.replace, { id: "1:1", revision: 4 });
  }
});
