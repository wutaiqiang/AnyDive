const { test } = require("node:test");
const assert = require("node:assert/strict");
const { tipsFor, prompt } = require("../app/handbook");

test("handbook returns relevant tips for common apps in Chinese and English", () => {
  const wechat = tipsFor("切换到微信给张三发送链接");
  assert(wechat.length > 0);
  assert(wechat.some((tip) => /WeChat|微信/.test(tip)));
  const maps = tipsFor("zoom the map in");
  assert(maps.some((tip) => /Maps|scroll/.test(tip)));
  const transfer = tipsFor("用支付宝转账给张三");
  assert(transfer.some((tip) => /recipient|转账/.test(tip)));
  assert.deepEqual(tipsFor("讲个笑话"), []);
  assert.equal(tipsFor("微信发消息", 1).length, 1);
});

test("handbook prompt is compact and omitted when nothing matches", () => {
  assert.equal(prompt("what is the weather"), "");
  const text = prompt("小红书分享链接");
  assert.match(text, /^App handbook/);
  assert.match(text, /Xiaohongshu/);
  assert(text.length < 600);
});
