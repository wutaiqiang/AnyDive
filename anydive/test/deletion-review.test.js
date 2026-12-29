const test = require("node:test");
const assert = require("node:assert/strict");
const { Questions } = require("../app/questions");
const { reviewDeletion } = require("../app/deletion-review");
const { execute } = require("../app/pilot/execute");
const { parse } = require("../app/pilot/dsl");
const { EffectLedger } = require("../app/harness/effect-ledger");
function setup() {
  const questions = new Questions(() => {}),
    control = new AbortController(),
    events = [],
    reports = [];
  const ledger = new EffectLedger();
  const token = { scope: "desktop", goalId: 1, revision: 1 };
  let pointer = { x: 20, y: 20 };
  const ctx = {
    point: () => pointer,
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    mode: "standard",
    taken: () => false,
    driver: {
      move: (p) => {
        pointer = p;
      },
      press: (k) => events.push(k),
    },
    effects: { ledger, context: { token, app: "Editor", display: 1 } },
    approve: (detail, acknowledge, { signal, check }) =>
      reviewDeletion(detail, {
        signal,
        check,
        acknowledge,
        ask: (...args) => questions.ask(...args),
        restore: async () => true,
        report: (s) => reports.push(s),
      }),
  };
  const receipt = { completed: 0, frame: 1 };
  const run = () =>
    execute(
      parse('delete "draft.txt"\npress backspace'),
      ctx,
      control.signal,
      receipt,
    );
  return { questions, control, events, reports, ledger, ctx, receipt, run };
}
const tick = () => new Promise((r) => setImmediate(r));
test("confirmation dispatches exactly once, but only fresh evidence verifies the deletion", async () => {
  const f = setup(),
    running = f.run();
  await tick();
  assert.equal(f.questions.pending.kind, "deletion");
  assert.deepEqual(f.events, []);
  assert.equal(f.ledger.rows.size, 0);
  f.questions.answer("Delete");
  await running;
  assert.deepEqual(f.events, ["backspace"]);
  assert.equal(f.receipt.completed, 1);
  const [id] = f.receipt.effectIds;
  assert.equal(f.ledger.rows.get(id).state, "dispatched");
  f.ledger.reconcile(id, {
    state: "verified",
    evidence: {
      effectId: id,
      type: "observation",
      at: performance.now(),
      detail: "Fresh file list no longer contains draft.txt",
    },
  });
  assert.equal(f.ledger.rows.get(id).state, "verified");
  assert.deepEqual(f.reports, ["waiting", "answered"]);
});
for (const outcome of ["cancel", "timeout", "stop", "replaced", "focus"])
  test(`deletion ${outcome} never dispatches or acquires lasting permission`, async () => {
    const f = setup();
    if (outcome === "focus")
      f.ctx.approve = (detail, ack, context) =>
        reviewDeletion(detail, {
          ...context,
          ask: (...args) => f.questions.ask(...args),
          restore: async () => false,
        });
    let replaced = false;
    if (outcome === "replaced")
      f.ctx.checkWork = () => {
        if (replaced) throw new DOMException("Goal changed", "AbortError");
      };
    const rejected = assert.rejects(f.run());
    await tick();
    if (outcome === "timeout") f.questions.expire();
    else if (outcome === "stop") f.control.abort();
    else {
      if (outcome === "replaced") replaced = true;
      f.questions.answer(outcome === "cancel" ? "Cancel" : "Delete");
    }
    await rejected;
    assert.deepEqual(f.events, []);
    assert.equal(f.ledger.rows.size, 0);
    assert.equal(f.questions.answer("Delete"), false);
  });
test("a possibly dispatched deletion remains unknown and cannot be replayed by confirming again", async () => {
  const f = setup();
  f.ctx.driver.press = () => {
    f.events.push("backspace");
    throw Error("native reply lost");
  };
  const rejected = assert.rejects(f.run(), /native reply lost/);
  await tick();
  f.questions.answer("Delete");
  await rejected;
  const [id] = f.receipt.effectIds;
  assert.equal(f.ledger.rows.get(id).state, "unknown");
  const again = assert.rejects(f.run(), /previous matching input/);
  await again;
  assert.equal(f.questions.pending, null);
  assert.deepEqual(f.events, ["backspace"]);
});
