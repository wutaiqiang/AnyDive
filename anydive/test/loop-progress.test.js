const test = require("node:test");
const assert = require("node:assert/strict");
const { batchGuard } = require("../app/pilot/loop-guard");
const { parse } = require("../app/pilot/dsl");
const verified = (id, evidence = "Fresh visible result") => ({
  id,
  status: "verified",
  frame: id,
  observedFrame: id + 1,
  evidence,
});
const view = new Uint8Array(5760);
test("a verified Send followed by a different verified draft permits the same Send button", () => {
  const guard = batchGuard();
  const send = parse("click 800,900"),
    draft = parse('type "second item"');
  assert.equal(guard(send, "first", view), null);
  guard.verified(verified(1), send);
  assert.equal(guard(draft, "second", view), null);
  guard.verified(verified(2), draft);
  assert.equal(guard(send, "third", view), null);
});
test("immediate replay of a verified action remains guarded", () => {
  const guard = batchGuard(),
    send = parse("click 800,900");
  guard(send, "first", view);
  guard.verified(verified(1), send);
  assert.deepEqual(guard(send, "second", view), { replan: true });
});
test("unknown sends survive unrelated success, new pixels, observes and missing evidence", () => {
  for (const first of [null, { status: "unverified" }, verified(1, "")]) {
    const guard = batchGuard(),
      send = parse("click 800,900"),
      draft = parse('type "second"');
    guard(send, "first", view);
    guard.verified(first, send);
    guard(draft, "draft", view);
    guard.verified(verified(2), draft);
    guard.verified(verified(3), parse("observe"));
    assert(guard(send, "new-frame", view)?.replan);
  }
});
