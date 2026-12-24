const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  targetLabel,
  preselectTarget,
} = require("../app/harness/screen-fast-path");

test("screen digest controls provide a unique local pre-select", () => {
  const controls = [
    ["button", "取消", 300, 900],
    ["button", "发送", 500, 900],
    ["link", "设置", 800, 90],
  ];
  assert.equal(targetLabel("点击发送按钮"), "发送");
  assert.equal(targetLabel("please click the send button"), "send");
  assert.deepEqual(preselectTarget("点击发送", controls), {
    x: 500,
    y: 900,
    source: "screenDigest",
  });
  assert.equal(preselectTarget("点击这个按钮", controls), null);
  assert.equal(
    preselectTarget("点击发送", [
      ["button", "发送", 500, 900],
      ["link", "发送", 600, 900],
    ]),
    null,
  );
});
