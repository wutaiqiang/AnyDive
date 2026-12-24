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
  const xhs = tipsFor("打开小红书网页版");
  assert(xhs.some((tip) => /open_url|xiaohongshu\.com/.test(tip)));
  const video = tipsFor("播放这个视频");
  assert(video.some((tip) => /play\/pause|space once/.test(tip)));
  const contact = tipsFor("搜索李佳怡的拼音");
  assert(contact.some((tip) => /speechPhonetics|ask_user/.test(tip)));
  const zhihu = tipsFor("知乎这个回答是什么时候发布的");
  assert(
    zhihu.some((tip) => /Zhihu/.test(tip) && /timestamp|发布于/.test(tip)),
  );
  const browser = tipsFor("在浏览器网页里找链接");
  assert(browser.some((tip) => /webPage|screenshot/.test(tip)));
  const volume = tipsFor("把系统音量调大一点");
  assert(volume.some((tip) => /volumeup|volumedown|mute/.test(tip)));
  const brightness = tipsFor("把屏幕亮度调低一点");
  assert(brightness.some((tip) => /brightnessdown|brightnessup/.test(tip)));
  const switching = tipsFor("三指上滑切换程序");
  assert(switching.some((tip) => /Mission Control|ctrl\+up/.test(tip)));
  const human = tipsFor("打开设置并点击确定");
  assert(human.some((tip) => /Focus first|shortcut|label/.test(tip)));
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
