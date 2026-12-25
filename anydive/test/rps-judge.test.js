const test = require("node:test");
const assert = require("node:assert/strict");
const { judge } = require("../app/rps-judge");
const { command } = require("../app/scene-watch");
const poses = (a, b) => ({
  settled: true,
  hands: [
    { side: "left", gesture: a, confidence: 0.9 },
    { side: "right", gesture: b, confidence: 0.9 },
  ],
});
const read = (v) => judge({ content: JSON.stringify(v) });
test("all nine pose pairs use deterministic rules, including ties", () => {
  const names = { rock: "石头", paper: "布", scissors: "剪刀" };
  const beats = { rock: "scissors", scissors: "paper", paper: "rock" };
  for (const a of Object.keys(names))
    for (const b of Object.keys(names)) {
      const value = read(poses(a, b));
      assert.equal(value.key, `rps:${a}:${b}`);
      assert.equal(
        value.message,
        a === b ? "平局，再来一次。" : `${names[beats[a] === b ? a : b]}赢了。`,
      );
    }
});
test("unclear, moving, occluded and more than two hands never announce a winner", () => {
  const cases = [
    poses("unknown", "rock"),
    { ...poses("rock", "paper"), settled: false },
    { settled: true, hands: [] },
  ];
  const low = poses("rock", "paper");
  low.hands[0].confidence = 0.2;
  cases.push(low);
  const many = poses("rock", "paper");
  many.hands.push({ side: "left", gesture: "rock", confidence: 1 });
  cases.push(many);
  for (const value of cases) assert.equal(read(value).phase, "waiting");
  assert.throws(() => judge({ tool_calls: [{}], content: "{}" }));
});
test("an explicit judge request starts observation but rules/questions do not", () => {
  assert.equal(command("我们玩石头剪刀布，你来当裁判").action, "start");
  assert.equal(command("石头剪刀布的规则是什么"), null);
  assert.equal(command("石头剪刀布谁赢了"), null);
  assert.equal(command("停止裁判").action, "stop");
});
test("negated role requests and explanations do not opt into continuous camera observation", () => {
  for (const value of [
    "不用你来当裁判，我们玩石头剪刀布",
    "不要开始当石头剪刀布裁判",
    "石头剪刀布应该怎么当裁判？",
    "你能当石头剪刀布裁判吗",
  ])
    assert.equal(command(value), null, value);
});
