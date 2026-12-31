const test = require("node:test");
const assert = require("node:assert/strict");
const { recoveryQuestion } = require("../app/pilot/recovery-question");

for (const reason of [
  "capture-context-unstable",
  "capture-timeout",
  "model-unavailable",
])
  test(`recovery asks for relevant help, not a generic continue: ${reason}`, () => {
    const value = recoveryQuestion({
      reason,
      request: "找两篇新闻发到指定群",
      target: "第二篇新闻搜索框",
    });
    assert.deepEqual(value.options, []);
    assert.match(value.question, /[？]/u);
    assert.doesNotMatch(
      value.question,
      /说.{0,3}继续|点击继续|预算|额度|token/u,
    );
    assert.doesNotMatch(value.question, /发送成功|已经完成/u);
  });

test("English recovery questions keep the same factual boundary", () => {
  const value = recoveryQuestion({
    reason: "capture-timeout",
    request: "Find the second article",
  });
  assert.match(value.question, /Screen capture timed out/);
  assert.match(value.question, /permission prompt/);
  assert.doesNotMatch(value.question, /say continue|completed/);
});

for (const reason of [
  "recovery-no-progress",
  "recovery-no-new-route",
  "recovery-wait-expired",
  "protocol-format",
  "execution-unconfirmed",
])
  test(`internal failure does not manufacture a user question: ${reason}`, () => {
    assert.equal(
      recoveryQuestion({ reason, request: "发两条新闻", target: "消息输入框" }),
      null,
    );
  });
