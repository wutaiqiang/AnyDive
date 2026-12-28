const test = require("node:test");
const assert = require("node:assert/strict");
const { Conversation } = require("../app/pilot/conversation");
const { captureVisualReference } = require("../app/visual-reference");
const { locateObject } = require("../app/locate-object");

const owner = { id: "owner", role: "owner" };
const goal = { scope: "desktop", goalId: 1, revision: 1 };
const options = {
  request: "圈出贸易战的新闻",
  scope: "desktop",
  speaker: owner,
  goal,
};
const receipt = {
  source: "screen",
  target: "贸易战的新闻",
  label: "某国公布贸易调查结果",
  box: [80, 100, 200, 150],
  frameTime: 1200,
  state: "dispatched",
};

test("fast markers feed the same scoped memory before a short follow-up, without taking over an active turn", async (t) => {
  const c = new Conversation();
  t.after(() => c.clear());
  const active = c.start();
  const first = captureVisualReference(c, options);
  assert(first.record(receipt));
  assert(!first.record(receipt));
  assert.equal(c.active, active);
  const ctx = captureVisualReference(c, {
    ...options,
    request: "刚刚圈的那条新闻再圈一下",
  }).context();
  assert.equal(ctx.previousTurns.length, 1);
  assert.match(ctx.previousTurns[0].answer, /某国公布贸易调查结果/);
  assert.match(ctx.previousTurns[0].answer, /referenceOnly/);
  let body;
  const result = await locateObject(
    {
      host: "fixture",
      base: "https://example.test/v1",
      model: "fixture",
      key: "fixture",
    },
    "data:image/jpeg;base64,YQ==",
    "刚刚的新闻",
    {
      context: ctx,
      latestRequest: "刚刚圈的那条新闻再圈一下",
      request: async (_, init) => {
        body = JSON.parse(init.body);
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  found: true,
                  ambiguous: false,
                  confidence: 0.95,
                  box: [90, 80, 220, 140],
                  label: receipt.label,
                }),
              },
            },
          ],
        });
      },
    },
  );
  const sent = JSON.parse(body.messages[1].content[0].text);
  assert.deepEqual(sent.scopedContext, ctx);
  assert.match(
    body.messages[0].content,
    /old box must NEVER supply coordinates/,
  );
  assert.deepEqual(result.box, [90, 80, 220, 140]);
  assert(!body.tools);
});

test("expired markers retain referents across stop, not live handles; source/speaker boundaries isolate memory", (t) => {
  let now = 10000;
  const c = new Conversation({ now: () => now });
  t.after(() => c.clear());
  captureVisualReference(c, options).record(receipt);
  now += 10000; // Beyond every marker TTL, still within dialogue retention.
  const row = captureVisualReference(c, options).context().previousTurns[0];
  assert.match(row.answer, /贸易战/);
  assert(!row.answer.includes('"visible":true'));
  for (const change of [
    { scope: "call:0:owner" },
    { speaker: { id: "guest:1", role: "guest" } },
  ])
    assert.equal(
      captureVisualReference(c, { ...options, ...change }).context()
        .previousTurns.length,
      0,
    );
  c.finish(c.start(), "停止", "已停止", "cancelled", {
    goal,
    speakerIdentity: owner,
  });
  const retained = captureVisualReference(c, options).context().previousTurns;
  assert.equal(retained.length, 1);
  assert.equal(retained[0].effectReceipt, true);
  assert.match(retained[0].answer, /贸易战/);
});

test("failed/unscoped/guest/stale receipts cannot claim success; one source cannot overwrite another", (t) => {
  const c = new Conversation();
  t.after(() => c.clear());
  for (const change of [
    { goal: undefined },
    { goal: { ...goal, scope: "call" } },
    { speaker: { id: "guest", role: "guest" } },
  ])
    assert(
      !captureVisualReference(c, { ...options, ...change }).record(receipt),
    );
  for (const change of [
    { state: "failed" },
    { source: "unknown" },
    { box: [-1, 0, 100, 100] },
  ])
    assert(
      !captureVisualReference(c, options).record({ ...receipt, ...change }),
    );
  const late = captureVisualReference(c, options);
  c.clear();
  assert(!late.record(receipt));
  assert.equal(late.context(), undefined);
  const current = captureVisualReference(c, {
    ...options,
    key: "fixture-secret",
  });
  assert(
    current.record({
      ...receipt,
      source: "camera",
      state: "rendered",
      label: "fixture-secret 充电宝",
    }),
  );
  const answer = c.context().previousTurns[0].answer;
  assert.match(answer, /camera/);
  assert.match(answer, /充电宝/);
  assert(!answer.includes("fixture-secret"));
});

test("implicit visual purpose stays a historical shared-memory receipt, never a fresh success claim", (t) => {
  const c = new Conversation();
  t.after(() => c.clear());
  const memory = captureVisualReference(c, {
    request: "这个盖子套哪个笔",
    scope: "call:1:owner",
    speaker: { id: "owner", role: "owner" },
    goal: { goalId: 8, revision: 1, scope: "call:1:owner" },
  });
  assert(
    memory.record({
      source: "camera",
      target: "蓝色笔",
      label: "蓝色笔",
      box: [100, 100, 100, 100],
      frameTime: 50,
      state: "rendered",
      purpose: "compare",
    }),
  );
  const result = JSON.parse(c.context().previousTurns[0].answer);
  assert.equal(result.purpose, "compare");
  assert.equal(result.referenceOnly, true);
  assert.match(result.policy, /not current visibility/);
});
