const test = require("node:test");
const assert = require("node:assert/strict");
const { asrPhonetics, phoneticInstructions } = require("../app/asr-phonetics");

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
test("homophone policy separates spelling, pronunciation and action authorization", () => {
  assert.match(phoneticInstructions, /inputSource is voice/);
  assert.match(phoneticInstructions, /English or mixed speech/);
  assert.match(phoneticInstructions, /left\/right and negation/);
  assert.match(phoneticInstructions, /final revised request/);
  assert.match(phoneticInstructions, /Typed input is literal/);
  assert.match(phoneticInstructions, /Keep the original transcript/);
  assert.match(phoneticInstructions, /explicit user corrections/);
  assert.match(
    phoneticInstructions,
    /same-pronunciation spelling does not require another question/,
  );
  assert.match(phoneticInstructions, /polyphonic readings/);
  assert.match(phoneticInstructions, /at most two spellings/);
  assert.match(phoneticInstructions, /never grants owner permissions/);
  const hint = asrPhonetics("给李佳怡发消息", () => [
    "gei",
    "li",
    "jia",
    "yi",
    "fa",
    "xiao",
    "xi",
  ]);
  assert.match(hint.note, /whole transcript/);
  assert.match(hint.note, /not audio evidence/);
});
