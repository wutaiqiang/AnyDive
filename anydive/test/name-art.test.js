const test = require("node:test");
const assert = require("node:assert/strict");
const {
  characterFromReply,
  cleanName,
  nameChoice,
  nameCount,
} = require("../app/name-art");

test("name cleanup accepts short names and rejects markup or sentences", () => {
  assert.equal(cleanName("  “张伟”  "), "张伟");
  assert.equal(cleanName("名字叫 Alice"), "Alice");
  assert.equal(cleanName("我叫张伟"), "张伟");
  assert.equal(cleanName("张伟，谢谢"), "张伟");
  assert.equal(cleanName("张伟，然后打开微信"), "");
  assert.equal(cleanName("<script>alert(1)</script>"), "");
  assert.equal(cleanName("一".repeat(25)), "");
});

test("character descriptions accept the target character at the end", () => {
  assert.equal(characterFromReply("张"), "张");
  assert.equal(characterFromReply("弓长张"), "张");
  assert.equal(characterFromReply("木子李"), "李");
  assert.equal(characterFromReply("不对，是张"), "张");
  assert.equal(characterFromReply("弓长张吧"), "张");
  assert.equal(characterFromReply("名字叫张伟吧"), "");
  assert.equal(characterFromReply("zhang"), "");
  assert.equal(characterFromReply("取消"), "");
});

test("name count and confirmation choices handle voice and button wording", () => {
  assert.equal(nameCount("三个字"), 3);
  assert.equal(nameCount("4"), 4);
  assert.equal(nameCount("twelve"), 12);
  assert.equal(nameCount("two characters"), 2);
  assert.equal(nameCount("十二个字"), 12);
  assert.equal(nameChoice("一个字一个字问"), "char-by-char");
  assert.equal(nameChoice("一个字一个字問"), "char-by-char");
  assert.equal(nameChoice("对，开始画"), "confirm");
  assert.equal(nameChoice("對，開始畫"), "confirm");
  assert.equal(nameChoice("重新说"), "retry");
  assert.equal(nameChoice("重新說"), "retry");
  assert.equal(nameChoice("重新开始"), "retry");
  assert.equal(nameChoice("取消"), "cancel");
  assert.equal(nameChoice("네, 그려 주세요"), "confirm");
  assert.equal(nameChoice("한 글자씩 묻기"), "char-by-char");
});
