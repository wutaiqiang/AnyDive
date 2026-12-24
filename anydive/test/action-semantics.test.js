const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parse, planBatch } = require("../app/pilot/dsl");
const {
  capabilities,
  precondition,
  barrier,
  repeatKind,
} = require("../app/pilot/action-semantics");

test("capabilities recognize browsers and leave unknown apps permissive", () => {
  assert.equal(capabilities("Safari").browser, true);
  assert.equal(capabilities("Google Chrome").browser, true);
  assert.equal(capabilities("WeChat").browser, false);
  assert.deepEqual(capabilities("").browser, null);
  assert.deepEqual(capabilities("SomeNewApp").browser, false);
});

test("browser-only shortcuts are rejected in a known non-browser app", () => {
  const [address] = parse("hotkey cmd+l");
  const blocked = precondition(address, { app: "WeChat" });
  assert.equal(blocked.code, "browser-only");
  assert.match(blocked.reason, /WeChat/);
  assert.equal(precondition(address, { app: "Safari" }), null);
  assert.equal(precondition(address, { app: "" }), null);
  const [back] = parse("hotkey cmd+w");
  assert.equal(precondition(back, { app: "WeChat" }), null);
});

test("a batch is split when later commands depend on an unobserved screen", () => {
  const cut = barrier(parse("click 466,397\nhotkey cmd+l\nhotkey cmd+c"));
  assert.deepEqual(cut, { index: 1, reason: "navigation" });
  assert.deepEqual(barrier(parse("click 466,397\nswitch 微信")), {
    index: 1,
    reason: "app-switch",
  });
  assert.deepEqual(barrier(parse("switch 微信\nclick 10,20")), {
    index: 1,
    reason: "app-switch",
  });
  assert.deepEqual(barrier(parse("press space\npress space")), {
    index: 1,
    reason: "toggle",
  });
  assert.deepEqual(barrier(parse("press enter\nhotkey cmd+l")), {
    index: 1,
    reason: "navigation",
  });
});

test("form fill and direct scroll-close sequences stay in one batch", () => {
  assert.equal(barrier(parse("click 12,34\npress enter")), null);
  assert.equal(barrier(parse('click 12,34\ntype "hello"\npress enter')), null);
  assert.equal(
    barrier(parse('hotkey cmd+l\ntype "https://a.test"\npress enter')),
    null,
  );
  assert.equal(
    barrier(parse('hotkey cmd+t\ntype "a.test"\npress enter')),
    null,
  );
  assert.equal(barrier(parse("scroll -500\nhotkey cmd+l")), null);
  assert.equal(barrier(parse("move 10,20\nobserve 100")), null);
});

test("scrolling waits for a fresh frame before reading further or acting", () => {
  assert.deepEqual(barrier(parse("scroll -400\nscroll -400")), {
    index: 1,
    reason: "scroll",
  });
  assert.deepEqual(barrier(parse("scroll 400\nclick 50,60")), {
    index: 1,
    reason: "scroll",
  });
  assert.deepEqual(barrier(parse("click 10,20\nscroll 400")), {
    index: 1,
    reason: "scroll",
  });
  assert.equal(barrier(parse("scroll 400\nobserve 300")), null);
  assert.equal(barrier(parse("scroll 10,20 400")), null);
});

test("planBatch cuts the batch before navigation and reports the barrier", () => {
  const plan = planBatch(
    "click 466,397\nhotkey cmd+l\nhotkey cmd+c\nswitch 微信",
    "darwin",
  );
  assert.deepEqual(plan.steps, [{ action: "click", x: 466, y: 397 }]);
  assert.equal(plan.commands, "click 466,397");
  assert.equal(plan.discarded, "hotkey cmd+l\nhotkey cmd+c\nswitch 微信");
  assert.equal(plan.barrier, "navigation");
  const intact = planBatch("click 12,34\npress enter", "darwin");
  assert.equal(intact.steps.length, 2);
  assert.equal(intact.commands, undefined);
});

test("structural shortcut kinds are derived from the action, not wording", () => {
  assert.equal(repeatKind(parse("hotkey cmd+w")[0]), "close");
  assert.equal(repeatKind(parse("hotkey cmd+r")[0]), "reload");
  assert.equal(repeatKind(parse("hotkey cmd+t")[0]), "newTab");
  assert.equal(repeatKind(parse("hotkey cmd+q")[0]), "quit");
  assert.equal(repeatKind(parse("click 10,20")[0]), "");
});
