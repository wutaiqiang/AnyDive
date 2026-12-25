const test = require("node:test");
const assert = require("node:assert/strict");
const {
  command,
  parse,
  validBox,
  markerBox,
  createMarker,
} = require("../app/visual-hint");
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
  assert.deepEqual(command("你能框出 那个吊灯的位置"), {
    target: "那个吊灯",
    shape: "box",
  });
  assert.deepEqual(command("你可以框出那个吊灯的位置吗？"), {
    target: "那个吊灯",
    shape: "box",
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
test("location source survives either side of the verb; contradictory sources are not guessed", () => {
  assert.deepEqual(command("圈出视频号图标"), { target: "视频号图标" });
  assert.deepEqual(command("视频号在哪里"), { target: "视频号" });
  for (const input of [
    "圈出屏幕上的搜索按钮",
    "屏幕上圈出搜索按钮",
    "把桌面上的搜索按钮圈起来",
  ])
    assert.deepEqual(
      command(input),
      { source: "screen", target: "搜索按钮" },
      input,
    );
  assert.deepEqual(command("圈出视频里的杯子"), {
    source: "camera",
    target: "杯子",
  });
  assert.deepEqual(command("把摄像头里的杯子框出来吧"), {
    source: "camera",
    target: "杯子",
    shape: "box",
  });
  for (const input of [
    "屏幕上圈出视频里的杯子",
    "把屏幕上的按钮圈起来然后点击它",
    "不要把桌面上的按钮圈起来",
    "圈出屏幕上的",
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
test("the visual enclosure pads the target in screen pixels without changing grounding coordinates", () => {
  const box = [200, 300, 100, 80];
  for (const [width, height] of [
    [1920, 1080],
    [800, 1200],
    [640, 480],
  ]) {
    const expanded = markerBox(box, width, height);
    assert(expanded[0] < box[0] && expanded[1] < box[1]);
    assert(expanded[2] > box[2] && expanded[3] > box[3]);
    assert(
      Math.abs(
        (box[0] - expanded[0]) * width - (box[1] - expanded[1]) * height,
      ) < 1e-6,
    );
    assert.deepEqual(box, [200, 300, 100, 80]);
    for (const edge of [
      [0, 0, 50, 60],
      [950, 940, 50, 60],
    ]) {
      const [x, y, w, h] = markerBox(edge, width, height);
      assert(x >= 0 && y >= 0 && x + w <= 1000 && y + h <= 1000);
    }
  }
  assert.equal(markerBox([990, 990, 40, 40], 1920, 1080), null);
  assert.equal(markerBox(box, 0, 1080), null);
});
test("circle and box use the same bounded animated SVG renderer without HTML injection", () => {
  const document = {
    createElementNS: (_ns, tag) => ({
      tag,
      attributes: {},
      setAttribute(key, value) {
        this.attributes[key] = String(value);
      },
    }),
  };
  for (const shape of ["circle", "box"]) {
    const node = createMarker(document, [200, 300, 100, 80], 1000, 800, shape);
    assert.equal(node.tag, shape === "circle" ? "ellipse" : "rect");
    assert.equal(node.attributes.pathLength, "1");
    assert.equal(node.attributes.class, "locationOutline");
    assert.equal(node.attributes.fill, "none");
  }
  assert.equal(
    createMarker(document, [200, 300, 100, 80], 1000, 800, "<svg>"),
    null,
  );
});
