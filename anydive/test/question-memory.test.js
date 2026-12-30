const test = require("node:test");
const assert = require("node:assert/strict");
const { QuestionMemory } = require("../app/pilot/question-memory");
const token = { scope: "desktop", goalId: 7, revision: 1 };

test("a reordered/paraphrased candidate question keeps one wait across worker and continue", () => {
  const memory = {};
  const q = new QuestionMemory(memory, token, { clock: () => 120.789 });
  const a = { question: "消息发给谁？", options: ["联系人甲", "联系人乙"] };
  const b = {
    question: "请选择一个收件人",
    options: [" 联系人乙 ", "联系人甲"],
  };
  const key = q.key(a, "recipient");
  assert.equal(key, q.key(b, "recipient"));
  assert(q.begin(key, a));
  assert.equal(q.begin(key, b), false);
  const resumed = new QuestionMemory(memory, { ...token, revision: 2 });
  assert.equal(resumed.begin(key, b), false);
  assert.equal(resumed.get(key).state, "unanswered");
  assert.equal(resumed.get(key).askedAt, 121);
  assert(resumed.answer(key, "联系人乙"));
  assert.equal(resumed.get(key).answer, "联系人乙");
  assert.equal(resumed.begin(key, b), false);
});

test("changed candidates, obligations or real owner steer are not a guessed reuse", () => {
  const memory = {},
    q = new QuestionMemory(memory, token);
  const value = { question: "选哪个？", options: ["A", "B"] };
  const key = q.key(value, "recipient");
  q.begin(key, value);
  assert.notEqual(q.key({ ...value, options: ["A", "C"] }, "recipient"), key);
  assert.notEqual(q.key(value, "folder"), key);
  assert.equal(
    new QuestionMemory(memory, { ...token, goalId: 8 }).get(key),
    undefined,
  );
  q.begin(key, value);
  assert.equal(
    new QuestionMemory(memory, token, { reset: true }).get(key),
    undefined,
  );
  assert.notEqual(
    q.key({ question: "收件地址？", options: [] }),
    q.key({ question: "保存路径？", options: [] }),
  );
});

test("question-memory capacity does not evict unanswered questions to mint fresh waits", () => {
  const q = new QuestionMemory({}, token);
  for (let i = 0; i < 32; i++) {
    const value = { question: String(i), options: [] };
    assert(q.begin(q.key(value), value));
  }
  const value = { question: "33", options: [] };
  assert.equal(q.begin(q.key(value), value), false);
  assert.equal(q.state.rows.length, 32);
  assert(
    q.state.rows.every((row) => row.state === "unanswered" && !row.answer),
  );
});

test("generic confirmation options do not transfer an answer to a different operation", () => {
  for (const options of [
    ["Yes", "No"],
    ["确认", "取消"],
  ]) {
    const q = new QuestionMemory({}, token);
    const a = { question: "删除第一份文件？", options };
    const b = { question: "发送第二份文件？", options };
    const key = q.key(a);
    assert(q.begin(key, a));
    assert(q.answer(key, options[0]));
    assert.notEqual(key, q.key(b));
    assert.equal(q.get(q.key(b)), undefined);
  }
  assert.deepEqual(new QuestionMemory(undefined, undefined).state.rows, []);
});
