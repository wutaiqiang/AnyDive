const test = require("node:test");
const assert = require("node:assert/strict");
const { readOnly } = require("../app/interaction");
const { replyKind, spokenReply, speechCommand } = require("../app/interaction");

test("clarifying a lookup target does not turn its factual answer into an operation notice", () => {
  const text = "邵文琪目前的任教城市是**上海**。";
  assert.equal(replyKind(text), "answer");
  assert.equal(replyKind(text, { clarified: true }), "answer");
  assert.equal(replyKind(text, { readOnly: true, acted: true }), "answer");
  assert.equal(
    replyKind("这是根据当前页面的解释。", { clarified: true }),
    "answer",
  );
  assert.equal(replyKind("打开网页后可以看到作者的引用。"), "answer");
  assert.equal(replyKind("已打开网页。", { clarified: true }), "result");
  assert.equal(replyKind("打开了网页。"), "result");
  assert.equal(
    replyKind("I have saved the file.", { clarified: true }),
    "result",
  );
  assert.equal(replyKind("Done", { clarified: true }), "result");
  assert.equal(replyKind("Done"), "result");
  assert.equal(replyKind("预览 · 未执行操作", { clarified: true }), "result");
  assert.equal(
    replyKind("操作结束", { clarified: true, acted: true }),
    "result",
  );
  assert.equal(replyKind("操作结束"), "result");
  assert.equal(replyKind("网页已打开。", { acted: true }), "result");
});
test("spoken result questions are read-only while explicit and polite action requests still operate", () => {
  for (const text of [
    "这位作者主要研究什么",
    "帮我总结一下当前页面",
    "这是什么意思",
    "现在有多少篇论文",
    "如何打开这个页面",
    "解释一下为什么失败了",
    "请比较这两个结果",
    "What does this result mean?",
    "Can you explain this page?",
  ])
    assert.equal(readOnly(text), true, text);
  for (const text of [
    "打开谷歌学术",
    "你能帮我打开谷歌学术吗",
    "查找这个作者有哪些论文",
    "把论文按年份排序",
    "然后打开第二篇",
    "继续",
    "Can you open Google Scholar?",
    "Please sort by year",
    "总结这页，然后打开下一页",
  ])
    assert.equal(readOnly(text), false, text);
});

test("only answers are read aloud; action results stay on screen", () => {
  assert.equal(spokenReply("已点击暂停按钮。", "result"), false);
  assert.equal(spokenReply("已打开网页。"), false);
  assert.equal(spokenReply("Done"), false);
  assert.equal(spokenReply("这是根据当前页面的解释。", "answer"), true);
  assert.equal(spokenReply("邵文琪目前的任教城市是上海。"), true);
  assert.equal(spokenReply("网页已打开。", "answer"), true);
  assert.equal(spokenReply("", "answer"), false);
});

test("short spoken commands can turn replies on or off", () => {
  for (const text of [
    "别读了",
    "不要朗读了",
    "不用念了",
    "静音",
    "闭嘴",
    "只显示文字就行",
    "stop reading",
    "don't read it aloud",
    "mute",
  ])
    assert.equal(speechCommand(text), "off", text);
  for (const text of ["朗读", "念出来", "打开朗读", "read aloud", "unmute"])
    assert.equal(speechCommand(text), "on", text);
  for (const text of [
    "这个视频讲了什么",
    "为什么没有声音",
    "打开网页后读一下标题",
    "把这段翻译成中文",
  ])
    assert.equal(speechCommand(text), null, text);
});
