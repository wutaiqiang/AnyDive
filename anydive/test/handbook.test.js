const { test } = require("node:test");
const assert = require("node:assert/strict");
const { tipsFor, prompt, entries, sources } = require("../app/handbook");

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

test("cross-app workflows retrieve both ends instead of the first app's entire handbook", () => {
  for (const destination of ["微信", "邮件"]) {
    const tips = tipsFor(`把小红书笔记链接发送给${destination}里的联系人`);
    assert(tips.some((tip) => /Cross-app handoff/.test(tip)));
    assert(tips.some((tip) => /Xiaohongshu/.test(tip)));
    assert(
      tips.some((tip) =>
        new RegExp(destination === "微信" ? "WeChat" : "Mail").test(tip),
      ),
    );
    assert(tips.length <= 4);
    assert(tips.join("").length <= 1400);
  }
});

test("domain and foreground context work without trusting page prose or lookalike domains", () => {
  const tips = tipsFor("把这个链接发给微信的联系人", {
    app: "Google Chrome",
    webPage: { url: "https://www.xiaohongshu.com/explore/123" },
  });
  assert(tips.some((tip) => /Xiaohongshu/.test(tip)));
  assert(tips.some((tip) => /WeChat/.test(tip)));
  assert(
    !tipsFor("讲个笑话", {
      webPage: {
        url: "https://xiaohongshu.com.evil.example/",
        title: "微信 转账 邮件",
      },
    }).length,
  );
  assert(
    !tipsFor("讲个笑话", { webPage: { url: "file:///xiaohongshu.com" } })
      .length,
  );
  assert(
    tipsFor("搜索联系人", { app: "Mail" }).some((tip) =>
      /To\/Cc\/Bcc/.test(tip),
    ),
  );
});

test("payment and recovery barriers take priority under tight budgets", () => {
  assert.match(tipsFor("微信转账", 1)[0], /Payment\/order barrier/);
  assert.match(tipsFor("邮件发错了，撤回", 1)[0], /Recovery first/);
  assert.deepEqual(tipsFor("微信", 0), []);
  assert.deepEqual(tipsFor("微信", { maxChars: 0 }), []);
  assert(tipsFor("微信邮件小红书Chrome", { limit: 100 }).length <= 8);
  assert(
    tipsFor("地图放大", { platform: "darwin" }).some((tip) =>
      /PAGE, not the map/.test(tip),
    ),
  );
  assert(!tipsFor("Finder", { platform: "win32" }).length);
});

test("catalog entries carry maintainable provenance instead of pretending all shortcuts were verified", () => {
  assert.equal(new Set(entries.map((entry) => entry.id)).size, entries.length);
  for (const entry of entries) {
    assert(entry.tips.length > 0);
    assert(entry.sources.length > 0);
    for (const id of entry.sources) assert(sources[id], `${entry.id}: ${id}`);
  }
  assert.equal(sources.chrome.status, "verified");
  assert.equal(sources.wechat.status, "blocked-403");
});

test("classic game handbooks distinguish LoL and Honor of Kings surfaces and keep destructive actions gated", () => {
  const lol = tipsFor("英雄联盟训练模式调整键位");
  assert(lol.some((tip) => /Game session barrier/.test(tip)));
  assert(lol.some((tip) => /League of Legends:/.test(tip)));
  const honor = tipsFor("王者荣耀打开训练营");
  assert(honor.some((tip) => /phone mirroring, official cloud play/.test(tip)));
  assert(honor.some((tip) => /Do not invent a native Mac client/.test(tip)));
  assert.match(tipsFor("王者荣耀充值点券", 1)[0], /Payment\/order barrier/);
  assert(
    tipsFor("调整一下", { app: "LeagueClientUx" }).some((tip) =>
      /League of Legends/.test(tip),
    ),
  );
  assert(
    tipsFor("看看页面", { url: "https://pvp.qq.com/" }).some((tip) =>
      /Honor of Kings/.test(tip),
    ),
  );
  assert(
    !tipsFor("讲个笑话", { url: "https://pvp.qq.com.evil.example" }).length,
  );
  for (const tips of [lol, honor]) {
    assert(tips.length <= 4);
    assert(tips.join("").length <= 1400);
  }
});

test("handbook prompt is compact and omitted when nothing matches", () => {
  assert.equal(prompt("what is the weather"), "");
  const text = prompt("小红书分享链接");
  assert.match(text, /^App handbook/);
  assert.match(text, /Xiaohongshu/);
  assert(text.length < 600);
});
