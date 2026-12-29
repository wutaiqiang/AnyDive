const test = require("node:test");
const assert = require("node:assert/strict");
const { review, parse } = require("../app/pilot/viewport-review");

test("eye can flag a missing output duty but cannot declare it delivered or execute it", () => {
  const value = {
    kind: "other",
    outcome: "uncertain",
    evidence: "The admitted request includes source reading after navigation.",
    requiredOutput: "read-aloud",
  };
  assert.deepEqual(parse({ content: JSON.stringify(value) }), value);
  for (const extra of [
    { requiredOutput: "click" },
    { kind: "seek" },
    { outcome: "reached" },
    { evidence: "" },
    { delivered: true },
  ])
    assert.throws(() =>
      parse({ content: JSON.stringify({ ...value, ...extra }) }),
    );
});

test("viewport eye sees the latest instruction, not an old goal, and has no tools", async () => {
  const result = await review(
    { host: "ollama", base: "http://localhost:11434/v1", model: "fixture" },
    {
      request: "滑到论文的实验部分",
      goal: "打开论文",
      image: "data:image/jpeg;base64,AQ==",
      signal: new AbortController().signal,
      transport: async (_, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.tools, undefined);
        assert.equal(body.response_format, undefined);
        assert.equal(body.max_tokens, 240);
        assert.match(body.messages[0].content, /table-of-contents/);
        assert.match(body.messages[0].content, /compound task/);
        assert.deepEqual(JSON.parse(body.messages[1].content[0].text), {
          latestRequest: "滑到论文的实验部分",
          goal: "打开论文",
        });
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  kind: "seek",
                  outcome: "reached",
                  evidence: "正文标题 5.1 Experimental Setup",
                }),
              },
            },
          ],
        });
      },
    },
  );
  assert.equal(result.outcome, "reached");
});

test("only bounded visual evidence can certify arrival; malformed/tools/other results cannot", () => {
  for (const content of [
    { kind: "seek", outcome: "reached", evidence: "" },
    { kind: "other", outcome: "reached", evidence: "done" },
    {
      kind: "seek",
      outcome: "reached",
      evidence: "title",
      commands: ["scroll 350"],
    },
    { kind: "seek", outcome: "reached", evidence: {} },
    { kind: "seek", outcome: "reached", evidence: "x".repeat(601) },
  ])
    assert.throws(() => parse({ content: JSON.stringify(content) }));
  assert.throws(() =>
    parse({
      content: '{"kind":"seek","outcome":"reached","evidence":"title"}',
      tool_calls: [{}],
    }),
  );
  assert.equal(
    parse({ content: '{"kind":"other","outcome":"uncertain","evidence":""}' })
      .kind,
    "other",
  );
});

test("playback eye reports control state; Harness, not model outcome, decides satisfaction", async () => {
  let body;
  const result = await review(
    { host: "ollama", base: "http://localhost:11434/v1", model: "fixture" },
    {
      request: "嗯 暂停播放 这个视频",
      goal: "播放视频",
      playback: "paused",
      image: "current-player",
      transport: async (_, options) => {
        body = JSON.parse(options.body);
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  kind: "media",
                  state: "paused",
                  evidence: "播放器左下角显示 Play 三角按钮",
                }),
              },
            },
          ],
        });
      },
    },
  );
  assert.equal(result.outcome, "reached");
  assert.equal(result.state, "paused");
  assert.equal(body.tools, undefined);
  assert.match(body.messages[0].content, /NEXT action/);
  assert.match(body.messages[0].content, /Moving pixels/);
  assert.equal(
    JSON.parse(body.messages[1].content[0].text).desiredPlayback,
    "paused",
  );
  const paused = {
    content: '{"kind":"media","state":"paused","evidence":"Play button"}',
  };
  assert.equal(parse(paused, "playing").outcome, "not-reached");
  for (const value of [
    { kind: "media", state: "paused", evidence: "" },
    { kind: "media", state: "paused", evidence: "Play", outcome: "reached" },
    { kind: "media", state: "paused", evidence: "Play", commands: "press k" },
    { kind: "media", state: "paused", evidence: {} },
    { kind: "seek", state: "paused", evidence: "Play" },
  ])
    assert.throws(() => parse({ content: JSON.stringify(value) }, "paused"));
  assert.throws(() => parse({ ...paused, tool_calls: [{}] }, "paused"));
  assert.equal(
    parse(
      { content: '{"kind":"media","state":"uncertain","evidence":""}' },
      "paused",
    ).outcome,
    "uncertain",
  );
});
