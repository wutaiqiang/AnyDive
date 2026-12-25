const test = require("node:test");
const assert = require("node:assert/strict");
const { command, parse, validBox } = require("../app/visual-hint");
test("changed target pixels reject stale desktop boxes; minor encode noise is tolerated", () => {
  const { similarPixels } = require("../app/locate-object");
  const a = Buffer.alloc(4096, 100),
    b = Buffer.alloc(4096, 104);
  assert.equal(similarPixels(a, b), true);
  b.fill(170, 0, 1200);
  assert.equal(similarPixels(a, b), false);
  assert.equal(similarPixels(null, b), false);
});
test("location commands carry an explicit source and reject mixed instructions", () => {
  assert.deepEqual(command("屏幕上的搜索按钮在哪儿？"), {
    source: "screen",
    target: "搜索按钮",
  });
  assert.deepEqual(command("视频里面的杯子在哪？"), {
    source: "camera",
    target: "杯子",
  });
  assert.deepEqual(command("圈出保存按钮"), { target: "保存按钮" });
  assert.deepEqual(command("你能框出 那个吊灯的位置"), { target: "那个吊灯" });
  assert.deepEqual(command("你可以框出那个吊灯的位置吗？"), {
    target: "那个吊灯",
  });
  assert.deepEqual(command("哪里有小猫"), { target: "小猫" });
  for (const input of [
    "圈出按钮然后点击它",
    "不要圈出小猫",
    "你能不能不要框出小猫",
    "你能框出小猫然后点付款吗",
    "画一个圆",
    "写字母 ABC",
    "你知道这个人住在哪里吗",
    "圈出",
    "x".repeat(200),
  ])
    assert.equal(command(input), null, input);
});
test("only one bounded confident box is admitted, never model tools, prose or invented fallback coordinates", () => {
  const response = (patch) => ({
    content: JSON.stringify({
      found: true,
      ambiguous: false,
      confidence: 0.9,
      box: [100, 200, 80, 60],
      ...patch,
    }),
  });
  assert.deepEqual(parse(response()), { box: [100, 200, 80, 60] });
  for (const patch of [
    { found: false },
    { ambiguous: true },
    { confidence: 0.6 },
    { confidence: 10 },
    { box: [990, 990, 20, 20] },
    { box: [0, 0, 0, 20] },
    { box: [0.5, 1, 20, 20] },
    { action: "click" },
  ])
    assert.equal(parse(response(patch)), null);
  assert.equal(
    parse({ ...response(), tool_calls: [{ function: { name: "click" } }] }),
    null,
  );
  assert.equal(parse({ content: "```json\n{}\n```" }), null);
  assert.equal(validBox([Infinity, 0, 20, 20]), false);
});
