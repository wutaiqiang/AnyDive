const test = require("node:test");
const assert = require("node:assert/strict");
const { asrPhonetics } = require("../app/asr-phonetics");

test("Chinese speech gets compact and spaced pinyin search hints", () => {
  const hint = asrPhonetics("给李佳怡发消息", () => [
    "gei",
    "li",
    "jia",
    "yi",
    "fa",
    "xiao",
    "xi",
  ]);
  assert.deepEqual(hint.syllables, [
    "gei",
    "li",
    "jia",
    "yi",
    "fa",
    "xiao",
    "xi",
  ]);
  assert.deepEqual(hint.search, [
    "geilijiayifaxiaoxi",
    "gei li jia yi fa xiao xi",
  ]);
  assert.match(hint.note, /homophone/);

  const repeated = asrPhonetics("看看", () => ["kan", "kan"]);
  assert.deepEqual(repeated.syllables, ["kan", "kan"]);
  assert.deepEqual(repeated.search, ["kankan", "kan kan"]);
});

test("pinyin hints are limited to Chinese text and tolerate native failures", () => {
  assert.equal(
    asrPhonetics("play video", () => ["play", "video"]),
    null,
  );
  assert.equal(
    asrPhonetics("李佳怡", () => {
      throw Error("native unavailable");
    }),
    null,
  );
  assert.deepEqual(
    asrPhonetics("李佳怡", () => ["li", "bad!", "jia", "yi"]).syllables,
    ["li", "jia", "yi"],
  );
  assert.equal(
    asrPhonetics("李佳怡", () => []),
    null,
  );
});
