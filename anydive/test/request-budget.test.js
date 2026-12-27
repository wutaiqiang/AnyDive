const test = require("node:test");
const assert = require("node:assert/strict");
const { reserve } = require("../app/pilot/request-budget");

test("reservation is UTF8-aware, counts images without their base64 expansion and reserves generated/tool overhead", () => {
  const base = { max_output_tokens: 2048, instructions: "短指令" };
  const checkpoint = (image) => [
    { content: [{ type: "input_image", image_url: image }] },
  ];
  assert.equal(
    reserve(base, checkpoint("small")),
    reserve(base, checkpoint("large".repeat(10000))),
  );
  assert(reserve(base, checkpoint("image")) > reserve(base, []));
  assert(
    reserve({ ...base, max_output_tokens: 4096 }, []) - reserve(base, []) >=
      2048,
  );
  assert(reserve({ ...base, instructions: "a".repeat(10000) }, []) > 18000);
});
