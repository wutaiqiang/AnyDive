const test = require("node:test");
const assert = require("node:assert/strict");
const { silenceMs, remainingMs } = require("../app/turn-endpoint");
test("a complete short marker command does not pay the unfinished-clause wait", () => {
  assert.equal(silenceMs("把笔圈一下"), 420);
  assert.equal(silenceMs("请圈出"), 850);
});
test("silence policy distinguishes incomplete thoughts, conversation, commands and stop", () => {
  assert.equal(silenceMs("往下挪一点"), 420);
  assert.equal(silenceMs("这里是什么？"), 600);
  assert.equal(silenceMs("把这个链接发给"), 850);
  assert.equal(silenceMs("我想"), 850);
  assert.equal(silenceMs("别念了"), 0);
  assert.equal(silenceMs("我还没说完"), 0);
});
test("endpoint wait includes silence already spent in VAD and ASR; no endless timer if PCM stops", () => {
  const group = { endpointMs: 256, end: 1000 };
  assert.equal(remainingMs(silenceMs, "往下挪一点", group, 8, 1000), 164);
  assert.equal(remainingMs(silenceMs, "往下挪一点", group, 8, 1200), 0);
  assert.equal(remainingMs(silenceMs, "把链接发给", group, 27, 1000), 0);
});
