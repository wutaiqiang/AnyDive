const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ScreenSemantic } = require("../app/harness/screen-semantic");

test("resident screen semantics skip unchanged frames and replace on change", async () => {
  let image = "screen-a",
    scans = 0,
    analyzed = 0,
    now = 100;
  const semantic = new ScreenSemantic({
    grab: async () => ({ image, description: { app: "Safari" } }),
    analyze: async () => {
      analyzed++;
      return {
        controls: [["button", "发送", 500, 900]],
        summary: "button: 发送 @500,900",
      };
    },
    clock: () => now,
  });
  const first = await semantic.refresh();
  assert.equal(first.app, "Safari");
  assert.deepEqual(first.controls[0], ["button", "发送", 500, 900]);
  assert.equal(semantic.stats.scans, 1);
  now = 200;
  await semantic.refresh();
  assert.equal(semantic.stats.scans, 1);
  assert.equal(semantic.stats.unchanged, 1);
  assert.equal(analyzed, 1);
  image = "screen-b";
  now = 300;
  const next = await semantic.refresh();
  assert.notEqual(next.hash, first.hash);
  assert.equal(semantic.stats.scans, 2);
  assert.equal(analyzed, 2);
  assert.equal(semantic.stats.lastAt, 300);
});

test("resident screen semantic loop stops with its controller", async () => {
  let updates = 0;
  const semantic = new ScreenSemantic({
    grab: async () => ({ image: "same" }),
    analyze: async () => ({ summary: "one" }),
    interval: 1,
    onset: 0,
    onUpdate: () => updates++,
  });
  semantic.start();
  for (let i = 0; i < 40 && !updates; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(updates, 1);
  assert.equal(semantic.running, true);
  semantic.stop();
  assert.equal(semantic.running, false);
});
