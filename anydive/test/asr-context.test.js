const test = require("node:test");
const assert = require("node:assert/strict");
const { asrContext } = require("../app/asr-context");
test("ASR context is small, sanitized and limited to configured names and current choices", () => {
  const terms = asrContext({
    ownerName: "小明",
    options: ["微信", "微信", "bad\ninput", "x".repeat(65)],
  });
  assert(terms.includes("小明"));
  assert(terms.includes("英雄联盟"));
  assert.equal(terms.filter((value) => value === "微信").length, 1);
  assert(!terms.some((value) => value.includes("\n") || value.length > 64));
  assert(asrContext({ options: null }).length <= 24);
  assert(
    !asrContext({ options: [] }).includes("小明"),
    "prior names do not persist",
  );
});
