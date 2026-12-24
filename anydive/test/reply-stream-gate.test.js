const test = require("node:test");
const assert = require("node:assert/strict");
const { ReplyStreamGate } = require("../app/reply-stream-gate");

test("revoked reply tokens never admit another chunk", () => {
  const gate = new ReplyStreamGate();
  const old = {};
  assert(gate.admit(old));
  gate.revoke();
  assert.equal(gate.admit(old), false);
  const next = {};
  assert(gate.admit(next));
  gate.revoke(old);
  assert.equal(
    gate.current,
    next,
    "old cancellation cannot stop the new reply",
  );
  assert(gate.admit(next));
});

test("only a live producer can admit speech; abort lets a new turn take ownership", () => {
  const gate = new ReplyStreamGate();
  const controller = new AbortController();
  const old = { signal: controller.signal };
  const next = {};
  assert(gate.admit(old));
  assert.equal(gate.admit(next), false);
  controller.abort();
  assert.equal(gate.admit(old), false);
  assert(gate.admit(next));
  assert.equal(gate.admit(null), false);
});
