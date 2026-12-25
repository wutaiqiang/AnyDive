const test = require("node:test");
const assert = require("node:assert/strict");
const { GameDialogue, parse, signature } = require("../app/game-dialogue");
const message = (value) => ({ content: JSON.stringify(value) });
const route = () => ({
  host: "compatible",
  base: "https://fixture.invalid/v1",
  model: "fixture",
  key: "fixture",
});
const output = (value) =>
  Response.json({
    choices: [{ finish_reason: "stop", message: message(value) }],
  });
test("language proposals are bounded data, with a code-generated operation signature", () => {
  const proposal = parse(
    message({
      kind: "binding",
      name: "攻击",
      summary: "空格对应攻击，请确认",
      command: { type: "key", key: "space" },
    }),
  );
  assert.equal(signature(proposal), "攻击 → key space");
  for (const command of [
    { type: "key", key: "cmd+w" },
    { type: "swipe", dx: 501, dy: 0 },
    { type: "type", text: "payload" },
    { type: "move", dx: -10, dy: Infinity },
  ])
    assert.throws(
      () => parse(message({ kind: "command", summary: "proposal", command })),
      /Invalid/,
    );
  assert.throws(
    () =>
      parse({
        ...message({ kind: "question", summary: "hello" }),
        tool_calls: [{}],
      }),
    /Invalid/,
  );
  assert.throws(() =>
    parse(
      message({
        kind: "mapping",
        summary: "proposal",
        mapping: { action: "click", trigger: "continuous" },
      }),
    ),
  );
});
test("a model may ask a follow-up, but only explicit binding confirmation populates the fast path", async () => {
  let request;
  const d = new GameDialogue({
    route,
    request: async (_, options) => {
      request = JSON.parse(options.body);
      return output({ kind: "question", summary: "这个游戏攻击用哪个键？" });
    },
  });
  const result = await d.propose("帮我攻击");
  assert.equal(result.kind, "question");
  assert.equal(d.lookup("攻击"), undefined);
  assert.equal(request.messages.length, 2);
  assert(!JSON.stringify(request).includes("image_url"));
  d.bind("攻击", { type: "key", key: "space" });
  assert.deepEqual(d.lookup("攻击。"), { type: "key", key: "space" });
  d.reset();
  assert.equal(d.lookup("攻击"), undefined);
});
test("cancelled language requests cannot append late proposals or bindings", async () => {
  let resolve;
  const d = new GameDialogue({
    route,
    request: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  const pending = d.propose("把跳跃叫做空格");
  const rejected = assert.rejects(pending);
  await new Promise((r) => setImmediate(r));
  d.cancel();
  resolve(
    output({
      kind: "binding",
      summary: "建议空格",
      name: "跳跃",
      command: { type: "key", key: "space" },
    }),
  );
  await rejected;
  assert.deepEqual(d.history, []);
  assert.equal(d.bindings.size, 0);
});
