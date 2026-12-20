const test = require("node:test");
const assert = require("node:assert/strict");
const { readOnly } = require("../app/interaction");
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
