const test = require("node:test");
const assert = require("node:assert/strict");
const { silenceMs, remainingMs } = require("../app/turn-endpoint");
test("a complete short marker command still leaves time for a continuation", () => {
  assert.equal(silenceMs("把笔圈一下"), 1000);
  assert.equal(silenceMs("请圈出"), 1200);
});
test("ordinary utterances share the continuation window; incomplete thoughts wait longer and stop stays immediate", () => {
  assert.equal(silenceMs("往下挪一点"), 1000);
  assert.equal(silenceMs("这里是什么？"), 1000);
  assert.equal(silenceMs("在新闻网站找两条光刻机新闻"), 1000);
  assert.equal(
    silenceMs(
      "在新闻网站找两条光刻机新闻，然后把完整的标题、摘要和链接发到工作软件里面的目标聊天群",
    ),
    1000,
  );
  assert.equal(silenceMs("把这个链接发给"), 1200);
  assert.equal(silenceMs("我想"), 1200);
  assert.equal(silenceMs("别念了"), 0);
  assert.equal(silenceMs("我还没说完"), 0);
  for (const control of ["取消。", "取消任务", "停一下", "cancel", "hold on"])
    assert.equal(silenceMs(control), 0);
});
test("endpoint wait includes silence already spent in VAD and ASR; no endless timer if PCM stops", () => {
  const group = { endpointMs: 256, end: 1000 };
  assert.equal(remainingMs(silenceMs, "往下挪一点", group, 8, 1000), 744);
  assert.equal(remainingMs(silenceMs, "往下挪一点", group, 8, 1200), 544);
  assert.equal(remainingMs(silenceMs, "往下挪一点", group, 8, 1744), 0);
  assert.equal(remainingMs(silenceMs, "把链接发给", group, 27, 1000), 336);
  assert.equal(remainingMs(silenceMs, "把链接发给", group, 38, 1000), 0);
  assert.equal(remainingMs(silenceMs, "别念了", group, 0, 1000), 0);
});
